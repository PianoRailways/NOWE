<?php
// Fahrten eines Betriebstags aus beiden Quellen (GTFS und API) in einheitlicher Form

require_once __DIR__ . '/core.php';

// Schlüssel: GTFS-Fahrten "fp2026:<trip_id>", reine API-Fahrten "api:<sjyid>"
function loadDayTrips(PDO $pdo, int $day): array {
    $trips = [];
    $apiByJy = [];
    foreach ($pdo->query('SELECT sjyid, first_station FROM api_trip WHERE op_day = ' . $day) as $r) {
        $apiByJy[$r['sjyid']] = $r['first_station'];
    }

    $q = $pdo->prepare('SELECT t.*,
        (SELECT station_id FROM trip_stop s WHERE s.trip_id = t.trip_id ORDER BY seq LIMIT 1 OFFSET 1) AS second,
        (SELECT station_id FROM trip_stop s WHERE s.trip_id = t.trip_id ORDER BY seq DESC LIMIT 1 OFFSET 1) AS penult,
        (SELECT platform FROM trip_stop s WHERE s.trip_id = t.trip_id ORDER BY seq LIMIT 1) AS first_platform,
        (SELECT platform FROM trip_stop s WHERE s.trip_id = t.trip_id ORDER BY seq DESC LIMIT 1) AS last_platform
        FROM trip t JOIN service_date d ON d.service_id = t.service_id WHERE d.date = ?');
    $q->execute([$day]);
    $gtfsJy = [];
    foreach ($q as $r) {
        if ($r['n_stops'] < 2) continue;
        $seen = $r['sjyid'] !== '' && isset($apiByJy[$r['sjyid']]);
        if ($r['sjyid'] !== '') $gtfsJy[$r['sjyid']] = true;
        $trips[$r['trip_id']] = [
            'key' => $r['trip_id'], 'source' => 'gtfs', 'sjyid' => $r['sjyid'],
            'number' => $r['short_name'], 'line' => $r['line'], 'category' => '', 'agency_id' => $r['agency_id'],
            'destination' => $r['headsign'],
            'first_station' => $r['first_station'], 'last_station' => $r['last_station'],
            'first_dep' => (int)$r['first_dep'], 'last_arr' => (int)$r['last_arr'],
            'second' => $r['second'], 'penult' => $r['penult'],
            'first_platform' => (string)$r['first_platform'], 'last_platform' => (string)$r['last_platform'],
            'api_seen' => $seen, 'api_first' => $seen ? $apiByJy[$r['sjyid']] : null,
        ];
    }

    $q = $pdo->prepare('SELECT t.*,
        (SELECT station_id FROM api_trip_stop s WHERE s.sjyid = t.sjyid AND s.op_day = t.op_day ORDER BY seq LIMIT 1 OFFSET 1) AS second,
        (SELECT station_id FROM api_trip_stop s WHERE s.sjyid = t.sjyid AND s.op_day = t.op_day ORDER BY seq DESC LIMIT 1 OFFSET 1) AS penult,
        (SELECT platform FROM api_trip_stop s WHERE s.sjyid = t.sjyid AND s.op_day = t.op_day ORDER BY seq LIMIT 1) AS first_platform,
        (SELECT platform FROM api_trip_stop s WHERE s.sjyid = t.sjyid AND s.op_day = t.op_day ORDER BY seq DESC LIMIT 1) AS last_platform
        FROM api_trip t WHERE t.op_day = ?');
    $q->execute([$day]);
    foreach ($q as $r) {
        if (isset($gtfsJy[$r['sjyid']])) continue;
        $key = 'api:' . $r['sjyid'];
        $trips[$key] = [
            'key' => $key, 'source' => 'api', 'sjyid' => $r['sjyid'],
            'number' => $r['short_name'], 'line' => $r['line'], 'category' => $r['category'], 'agency_id' => $r['agency_id'],
            'destination' => $r['destination'],
            'first_station' => $r['first_station'], 'last_station' => $r['last_station'],
            'first_dep' => (int)$r['first_dep'], 'last_arr' => (int)$r['last_arr'],
            'second' => $r['second'], 'penult' => $r['penult'],
            'first_platform' => (string)$r['first_platform'], 'last_platform' => (string)$r['last_platform'],
            'api_seen' => true, 'api_first' => $r['first_station'],
        ];
    }

    // Von Hand nachgetragene Fahrten (MIKU)
    foreach ($pdo->query('SELECT * FROM manual_trip WHERE op_day = ' . $day) as $r) {
        $key = 'miku:' . $r['train_number'];
        $trips[$key] = [
            'key' => $key, 'source' => 'miku', 'sjyid' => '',
            'number' => $r['train_number'], 'line' => '', 'category' => 'Dienst', 'agency_id' => '', 'destination' => '',
            'first_station' => $r['start_station'], 'last_station' => $r['end_station'],
            'first_dep' => (int)$r['start_time'], 'last_arr' => (int)$r['end_time'],
            'second' => null, 'penult' => null,
            'first_platform' => (string)$r['start_platform'], 'last_platform' => (string)$r['end_platform'],
            'api_seen' => false, 'api_first' => null,
        ];
    }
    return $trips;
}

// Halte einer Fahrt in Fahrtrichtung
function loadTripStops(PDO $pdo, array $trip, int $day): array {
    if ($trip['source'] === 'miku') {
        $q = $pdo->prepare('SELECT m.*, s1.name AS n1, s2.name AS n2 FROM manual_trip m
            LEFT JOIN station s1 ON s1.station_id = m.start_station LEFT JOIN station s2 ON s2.station_id = m.end_station
            WHERE m.op_day = ? AND m.train_number = ?');
        $q->execute([$day, $trip['number']]);
        $m = $q->fetch();
        return [
            ['seq' => 1, 'station_id' => $m['start_station'], 'name' => $m['n1'], 'platform' => (string)$m['start_platform'], 'arr' => null, 'dep' => (int)$m['start_time'], 'halt' => true],
            ['seq' => 2, 'station_id' => $m['end_station'], 'name' => $m['n2'], 'platform' => (string)$m['end_platform'], 'arr' => (int)$m['end_time'], 'dep' => null, 'halt' => true],
        ];
    }
    if ($trip['source'] === 'gtfs') {
        $q = $pdo->prepare('SELECT s.seq, s.station_id, st.name, s.platform, s.arr, s.dep, s.pickup, s.dropoff
            FROM trip_stop s LEFT JOIN station st ON st.station_id = s.station_id WHERE s.trip_id = ? ORDER BY s.seq');
        $q->execute([$trip['key']]);
        $rows = $q->fetchAll();
        foreach ($rows as &$r) $r['halt'] = !($r['pickup'] == 1 && $r['dropoff'] == 1);
        return $rows;
    }
    $q = $pdo->prepare('SELECT s.seq, s.station_id, st.name, s.platform, s.arr, s.dep, s.no_board, s.no_alight
        FROM api_trip_stop s LEFT JOIN station st ON st.station_id = s.station_id
        WHERE s.sjyid = ? AND s.op_day = ? ORDER BY s.seq');
    $q->execute([$trip['sjyid'], $day]);
    $rows = $q->fetchAll();
    foreach ($rows as &$r) $r['halt'] = !($r['no_board'] == 1 && $r['no_alight'] == 1);
    return $rows;
}
