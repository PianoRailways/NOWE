<?php
// GTFS-Import für den Fahrplan-Sammler: Fahrten MIT Halten, Zeiten, Gleisen und Verkehrstagen.
//
// Aufruf:
//   php gtfs_import.php --region=region.json                 lädt die Feeds aus config.php
//   php gtfs_import.php --region=region.json fp2026.zip [fp2027.zip]   lokale ZIPs, in Reihenfolge der Feeds
//
// region.json: {"stations": {"8508000": "Willisau", "8508001": "Gettnau"}}  oder einfach eine Liste von Nummern.
// Importiert werden alle Fahrten, die mindestens eine dieser Stationen anfahren, mit all ihren Halten.
// Der Lauf ersetzt die Daten der betroffenen Feeds, die API-Tabellen bleiben unberührt.

require __DIR__ . '/lib/core.php';

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }
ini_set('memory_limit', '1536M');
set_time_limit(0);

$opts = getopt('', ['region:', 'all-types', 'from:', 'to:'], $restIndex);
$zipArgs = array_slice($argv, $restIndex);
if (empty($opts['region']) || !is_file($opts['region'])) {
    fwrite(STDERR, "Aufruf: php gtfs_import.php --region=region.json [feed1.zip feed2.zip]\n");
    exit(2);
}
$railOnly = cfg('rail_only') && !isset($opts['all-types']);

// Region lesen
$regionRaw = json_decode(file_get_contents($opts['region']), true);
if (!is_array($regionRaw)) { fwrite(STDERR, "region.json ist kein gültiges JSON.\n"); exit(2); }
$regionList = $regionRaw['stations'] ?? $regionRaw;
$region = [];
foreach ($regionList as $k => $v) {
    // Entweder {"8500001": "Name"} (PHP macht daraus int-Schlüssel) oder ["8500001", ...]
    $id = stationFromRef((string)$k) ?? (is_string($v) ? stationFromRef($v) : null);
    if ($id) $region[$id] = true;
}
if (!$region) { fwrite(STDERR, "Keine gültigen Stationsnummern in der Region.\n"); exit(2); }
out('Region: ' . count($region) . ' Stationen');

$pdo = db();

function openCsv(ZipArchive $zip, string $name, array $required): array {
    $fp = $zip->getStream($name);
    if (!$fp) { fwrite(STDERR, "$name fehlt im ZIP.\n"); exit(1); }
    $header = fgetcsv($fp, 0, ',', '"', '');
    if (!$header) { fwrite(STDERR, "$name hat keinen Header.\n"); exit(1); }
    $header[0] = preg_replace('/^\xEF\xBB\xBF/', '', $header[0]);
    $idx = array_flip($header);
    foreach ($required as $col) {
        if (!isset($idx[$col])) { fwrite(STDERR, "Spalte '$col' fehlt in $name.\n"); exit(1); }
    }
    return [$fp, $idx, count($header)];
}

// Fahrten ohne original_trip_id: OJP-Fahrtnummer aus trip_id ableiten (wie GTFS/import_gts.php)
function deriveOjpId(string $tripId, string $direction): string {
    if (!preg_match('/^\.ojp-(\d+)-(\d+)-([A-Za-z]+)\.\d+\.[A-Za-z]+\.(\d+)\.(j\d+)$/', $tripId, $m)) return '';
    $dir = $direction === '1' ? 'R' : 'H';
    return sprintf('ojp:%s%03d:%s:%s:%s:%s', $m[1], (int)$m[2], $m[3], $dir, $m[5], $m[4]);
}

function isRail(int $type): bool { return $type === 2 || ($type >= 100 && $type <= 199); }

function importFeed(PDO $pdo, array $feed, string $source, int $from, int $to, array $region, bool $railOnly): void {
    $key = $feed['key'];
    out("[$key] Fenster $from bis $to");

    $zip = new ZipArchive();
    if ($zip->open($source) !== true) { fwrite(STDERR, "ZIP $key lässt sich nicht öffnen.\n"); exit(1); }

    // Alte Daten dieses Feeds entfernen
    $pdo->beginTransaction();
    $pdo->prepare('DELETE FROM trip_stop WHERE trip_id IN (SELECT trip_id FROM trip WHERE feed = ?)')->execute([$key]);
    $pdo->prepare('DELETE FROM trip WHERE feed = ?')->execute([$key]);
    $pdo->prepare('DELETE FROM service_date WHERE service_id IN (SELECT service_id FROM service WHERE feed = ?)')->execute([$key]);
    $pdo->prepare('DELETE FROM service WHERE feed = ?')->execute([$key]);
    $pdo->commit();

    // 1. stops.txt: stop_id -> Station und Gleis
    out("[$key] stops.txt");
    [$fp, $c, $n] = openCsv($zip, 'stops.txt', ['stop_id', 'stop_name']);
    $stopMap = [];      // stop_id => [station, platform]
    $stations = [];     // station => [name, lat, lon, isParent]
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < $n) continue;
        $sid = $r[$c['stop_id']];
        $station = stationFromRef($sid);
        if (!$station) continue;
        $platform = isset($c['platform_code']) ? trim($r[$c['platform_code']]) : '';
        if ($platform === '') {
            $parts = explode(':', $sid);
            $platform = $parts[2] ?? '';
        }
        $stopMap[$sid] = [$station, $platform];
        $isParent = (($c['location_type'] ?? null) !== null && $r[$c['location_type']] === '1') || str_starts_with($sid, 'Parent');
        if (!isset($stations[$station]) || ($isParent && !$stations[$station][3])) {
            $stations[$station] = [
                $r[$c['stop_name']],
                isset($c['stop_lat']) ? (float)$r[$c['stop_lat']] : null,
                isset($c['stop_lon']) ? (float)$r[$c['stop_lon']] : null,
                $isParent,
            ];
        }
    }
    fclose($fp);

    // 2. agency.txt
    if ($zip->locateName('agency.txt') !== false) {
        [$fp, $c, $n] = openCsv($zip, 'agency.txt', ['agency_id', 'agency_name']);
        $ins = $pdo->prepare('INSERT OR REPLACE INTO agency VALUES (?, ?)');
        $pdo->beginTransaction();
        while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
            if (count($r) < $n) continue;
            $aid = trim($r[$c['agency_id']]);
            if ($aid !== '') $ins->execute([$aid, trim($r[$c['agency_name']])]);
        }
        fclose($fp);
        $pdo->commit();
    }

    // 3. routes.txt: route_id -> [Linie, Typ, Betreiber]
    out("[$key] routes.txt");
    [$fp, $c, $n] = openCsv($zip, 'routes.txt', ['route_id', 'route_type']);
    $routes = [];
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < $n) continue;
        $type = (int)$r[$c['route_type']];
        if ($railOnly && !isRail($type)) continue;
        $routes[$r[$c['route_id']]] = [
            isset($c['route_short_name']) ? trim($r[$c['route_short_name']]) : '',
            $type,
            isset($c['agency_id']) ? trim($r[$c['agency_id']]) : '',
        ];
    }
    fclose($fp);
    out("[$key] Bahn-Linien: " . count($routes));

    // 4. Verkehrstage im Fenster
    out("[$key] calendar.txt / calendar_dates.txt");
    $window = [];
    $d = DateTimeImmutable::createFromFormat('Ymd', (string)$from);
    $end = DateTimeImmutable::createFromFormat('Ymd', (string)$to);
    for (; $d <= $end; $d = $d->modify('+1 day')) $window[] = [(int)$d->format('Ymd'), (int)$d->format('N') - 1];

    $svc = [];   // service-Name => id
    $svcId = function (string $name) use ($pdo, $key, &$svc): int {
        if (isset($svc[$name])) return $svc[$name];
        $pdo->prepare('INSERT OR IGNORE INTO service (feed, name) VALUES (?, ?)')->execute([$key, $name]);
        $st = $pdo->prepare('SELECT service_id FROM service WHERE feed = ? AND name = ?');
        $st->execute([$key, $name]);
        return $svc[$name] = (int)$st->fetchColumn();
    };

    $insDate = $pdo->prepare('INSERT OR IGNORE INTO service_date VALUES (?, ?)');
    $delDate = $pdo->prepare('DELETE FROM service_date WHERE service_id = ? AND date = ?');
    $pdo->beginTransaction();
    if ($zip->locateName('calendar.txt') !== false) {
        [$fp, $c, $n] = openCsv($zip, 'calendar.txt', [
            'service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date',
        ]);
        $dayCols = [$c['monday'], $c['tuesday'], $c['wednesday'], $c['thursday'], $c['friday'], $c['saturday'], $c['sunday']];
        while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
            if (count($r) < $n) continue;
            $id = $svcId($r[$c['service_id']]);
            $start = (int)$r[$c['start_date']];
            $stop = (int)$r[$c['end_date']];
            foreach ($window as [$date, $wd]) {
                if ($date < $start || $date > $stop) continue;
                if ($r[$dayCols[$wd]] === '1') $insDate->execute([$id, $date]);
            }
        }
        fclose($fp);
    }
    if ($zip->locateName('calendar_dates.txt') !== false) {
        [$fp, $c, $n] = openCsv($zip, 'calendar_dates.txt', ['service_id', 'date', 'exception_type']);
        while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
            if (count($r) < $n) continue;
            $date = (int)$r[$c['date']];
            if ($date < $from || $date > $to) continue;
            $id = $svcId($r[$c['service_id']]);
            $type = (int)$r[$c['exception_type']];
            if ($type === 1) $insDate->execute([$id, $date]);
            elseif ($type === 2) $delDate->execute([$id, $date]);
        }
        fclose($fp);
    }
    $pdo->commit();
    $active = [];
    foreach ($pdo->query('SELECT DISTINCT service_id FROM service_date') as $row) $active[(int)$row['service_id']] = true;

    // 5. trips.txt: nur Bahn-Fahrten mit Betrieb im Fenster
    out("[$key] trips.txt");
    [$fp, $c, $n] = openCsv($zip, 'trips.txt', ['route_id', 'service_id', 'trip_id']);
    $trips = [];   // trip_id => [service_id, short, route_id, headsign, sjyid]
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < $n) continue;
        $route = $r[$c['route_id']];
        if (!isset($routes[$route])) continue;
        $sid = $svc[$r[$c['service_id']]] ?? null;
        if ($sid === null || !isset($active[$sid])) continue;
        $sjy = isset($c['original_trip_id']) ? $r[$c['original_trip_id']] : '';
        if ($sjy === '') $sjy = deriveOjpId($r[$c['trip_id']], isset($c['direction_id']) ? $r[$c['direction_id']] : '0');
        $trips[$r[$c['trip_id']]] = [
            $sid,
            isset($c['trip_short_name']) ? trim($r[$c['trip_short_name']]) : '',
            $route,
            isset($c['trip_headsign']) ? $r[$c['trip_headsign']] : '',
            $sjy,
        ];
    }
    fclose($fp);
    out("[$key] Bahn-Fahrten im Fenster: " . count($trips));

    // 6. stop_times, erster Durchgang: welche Fahrten berühren die Region?
    out("[$key] stop_times.txt, Durchgang 1 (Region suchen)");
    $stReq = ['trip_id', 'stop_id', 'stop_sequence'];
    [$fp, $c, $n] = openCsv($zip, 'stop_times.txt', $stReq);
    $iTrip = $c['trip_id']; $iStop = $c['stop_id'];
    $touch = [];
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < $n) continue;
        $t = $r[$iTrip];
        if (isset($touch[$t]) || !isset($trips[$t])) continue;
        $st = $stopMap[$r[$iStop]][0] ?? null;
        if ($st !== null && isset($region[$st])) $touch[$t] = true;
    }
    fclose($fp);
    out("[$key] Fahrten durch die Region: " . count($touch));

    // 7. zweiter Durchgang: alle Halte dieser Fahrten speichern
    out("[$key] stop_times.txt, Durchgang 2 (Halte speichern)");
    [$fp, $c, $n] = openCsv($zip, 'stop_times.txt', $stReq);
    $iArr = $c['arrival_time'] ?? null; $iDep = $c['departure_time'] ?? null;
    $iPick = $c['pickup_type'] ?? null; $iDrop = $c['drop_off_type'] ?? null;
    $insStop = $pdo->prepare('INSERT OR REPLACE INTO trip_stop (trip_id, seq, station_id, stop_id, platform, arr, dep, pickup, dropoff) VALUES (?,?,?,?,?,?,?,?,?)');
    $pdo->beginTransaction();
    $rows = 0;
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < $n) continue;
        $t = $r[$iTrip];
        if (!isset($touch[$t])) continue;
        $sm = $stopMap[$r[$iStop]] ?? null;
        if ($sm === null) continue;
        $arr = $iArr !== null ? gtfsTime($r[$iArr]) : null;
        $dep = $iDep !== null ? gtfsTime($r[$iDep]) : null;
        $insStop->execute([
            $key . ':' . $t, (int)$r[$c['stop_sequence']], $sm[0], $r[$iStop], $sm[1],
            $arr ?? $dep, $dep ?? $arr,
            $iPick !== null ? (int)$r[$iPick] : 0, $iDrop !== null ? (int)$r[$iDrop] : 0,
        ]);
        if (++$rows % 200000 === 0) { $pdo->commit(); $pdo->beginTransaction(); }
    }
    fclose($fp);
    $pdo->commit();
    $zip->close();

    // 8. Fahrten eintragen
    $insTrip = $pdo->prepare('INSERT OR REPLACE INTO trip (trip_id, feed, service_id, short_name, line, route_type, agency_id, headsign, sjyid) VALUES (?,?,?,?,?,?,?,?,?)');
    $pdo->beginTransaction();
    foreach ($touch as $t => $_) {
        [$sid, $short, $route, $head, $sjy] = $trips[$t];
        [$line, $type, $agency] = $routes[$route];
        $insTrip->execute([$key . ':' . $t, $key, $sid, $short, $line, $type, $agency, $head, $sjy]);
    }
    $pdo->commit();

    // 9. Kennzahlen pro Fahrt (erste/letzte Station, Zeiten)
    out("[$key] Kennzahlen berechnen");
    $pdo->exec("UPDATE trip SET
        first_station = (SELECT station_id FROM trip_stop s WHERE s.trip_id = trip.trip_id ORDER BY seq LIMIT 1),
        last_station  = (SELECT station_id FROM trip_stop s WHERE s.trip_id = trip.trip_id ORDER BY seq DESC LIMIT 1),
        first_dep     = (SELECT dep FROM trip_stop s WHERE s.trip_id = trip.trip_id ORDER BY seq LIMIT 1),
        last_arr      = (SELECT arr FROM trip_stop s WHERE s.trip_id = trip.trip_id ORDER BY seq DESC LIMIT 1),
        n_stops       = (SELECT COUNT(*) FROM trip_stop s WHERE s.trip_id = trip.trip_id)
        WHERE feed = " . $pdo->quote($key));

    // 10. Ungenutzte Verkehrstage wegräumen
    $pdo->exec('DELETE FROM service_date WHERE service_id NOT IN (SELECT DISTINCT service_id FROM trip)');

    // 11. Stationen
    $up = $pdo->prepare('INSERT INTO station (station_id, name, lat, lon) VALUES (?,?,?,?)
        ON CONFLICT(station_id) DO UPDATE SET name = excluded.name, lat = excluded.lat, lon = excluded.lon');
    $pdo->beginTransaction();
    foreach ($pdo->query('SELECT DISTINCT station_id FROM trip_stop')->fetchAll(PDO::FETCH_COLUMN) as $sid) {
        if (isset($stations[$sid])) $up->execute([$sid, $stations[$sid][0], $stations[$sid][1], $stations[$sid][2]]);
    }
    $pdo->commit();

    $nTrips = (int)$pdo->query("SELECT COUNT(*) FROM trip WHERE feed = " . $pdo->quote($key))->fetchColumn();
    out("[$key] fertig: $nTrips Fahrten, $rows Halte");
}

// Fenster: config.php, mit --from/--to überschreibbar (z.B. für vergangene Tage aus einem älteren Feed)
$winFrom = isset($opts['from']) ? parseDateArg($opts['from']) : cfg('window_from');
$winTo = isset($opts['to']) ? parseDateArg($opts['to']) : cfg('window_to');

$feeds = cfg('feeds');
$sources = [];
if ($zipArgs) {
    // ZIP einem Feed zuordnen: über den Feed-Schlüssel im Dateinamen (fp2026.zip), sonst der Reihe nach
    $rest = [];
    foreach ($zipArgs as $z) {
        $hit = null;
        foreach ($feeds as $feed) if (str_contains(basename($z), $feed['key'])) { $hit = $feed['key']; break; }
        if ($hit && !isset($sources[$hit])) $sources[$hit] = $z; else $rest[] = $z;
    }
    foreach ($feeds as $feed) {
        if (!isset($sources[$feed['key']]) && $rest && max($winFrom, $feed['valid_from']) <= min($winTo, $feed['valid_to'])) $sources[$feed['key']] = array_shift($rest);
    }
} else {
    foreach ($feeds as $feed) {
        // Feeds ohne Überschneidung mit dem Fenster gar nicht erst laden
        if (max($winFrom, $feed['valid_from']) > min($winTo, $feed['valid_to'])) continue;
        $zipFile = dirname(cfg('db')) . '/feed_' . $feed['key'] . '.zip';
        out('Lade ' . $feed['key'] . ' herunter...');
        $fpZip = fopen($zipFile, 'w+');
        $ch = curl_init($feed['url']);
        curl_setopt_array($ch, [CURLOPT_FILE => $fpZip, CURLOPT_FOLLOWLOCATION => true, CURLOPT_TIMEOUT => 1800]);
        $ok = curl_exec($ch);
        $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        fclose($fpZip);
        if (!$ok || $code !== 200) { fwrite(STDERR, "Download {$feed['key']} fehlgeschlagen (HTTP $code).\n"); exit(1); }
        $sources[$feed['key']] = $zipFile;
    }
}

$imported = 0;
foreach ($feeds as $feed) {
    if (!isset($sources[$feed['key']])) continue;
    $from = max($winFrom, $feed['valid_from']);
    $to = min($winTo, $feed['valid_to']);
    if ($from > $to) { out('[' . $feed['key'] . '] ausserhalb des Fensters, übersprungen'); continue; }
    importFeed($pdo, $feed, $sources[$feed['key']], $from, $to, $region, $railOnly);
    $imported++;
}
if ($imported === 0) { fwrite(STDERR, "Kein Feed importiert.\n"); exit(1); }

// Region markieren
$pdo->exec('UPDATE station SET in_region = 0');
$mark = $pdo->prepare('UPDATE station SET in_region = 1 WHERE station_id = ?');
foreach (array_keys($region) as $id) $mark->execute([$id]);
$pdo->prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)')->execute(['gtfs_imported', date('c')]);
out('Import abgeschlossen.');
