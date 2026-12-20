<?php
// Soll-Fahrplan aus der GTFS-Datenbank, ohne API (nur Bahn). Auch für vergangene Tage im Importfenster.
//   ?q=Lang&exact[]=Langenthal                              Namensvorschläge, exact = Namen zum DiDok-Kürzel (zuerst)
//   ?station=Olten&date=2026-12-14&time=08:00&mode=dep      Abfahrten (mode=arr: Ankünfte)
//        optional: limit=40 (höchstens 200), until=HH:MM (Ende des Zeitfensters, dann bis 1500 Zeilen, für den Tagesvergleich)
//   ?sjyid=ch:1:sjyid:...&date=2026-12-14                   eine Fahrt mit allen Halten
//   ?id=123&date=2026-12-14                                 dasselbe über die interne ID (Fahrten ohne SJYID)
// Zeiten sind Fahrplanzeiten (Soll). Fahrten nach Mitternacht (Zeiten ab 24:00) erscheinen am Folgetag.

header('Content-Type: application/json; charset=utf-8');

function respond(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// "08:15:00" oder "25:10:00" in Sekunden
function secs(string $t): int {
    $p = explode(':', $t);
    return (int)$p[0] * 3600 + (int)($p[1] ?? 0) * 60 + (int)($p[2] ?? 0);
}

function hm(int $s): string {
    return sprintf('%02d:%02d', intdiv($s, 3600) % 24, intdiv($s % 3600, 60));
}

function shiftDate(string $iso, int $days): string {
    return (new DateTimeImmutable($iso . ' 12:00:00'))->modify(($days >= 0 ? '+' : '') . $days . ' day')->format('Y-m-d');
}

function decodeStops(?string $blob): array {
    if ($blob === null || $blob === '') return [];
    $json = gzuncompress(base64_decode($blob));
    return $json === false ? [] : (json_decode($json, true) ?: []);
}

$dbFile = __DIR__ . '/transit.sqlite';
if (!file_exists($dbFile)) respond(['error' => 'GTFS-Datenbank nicht vorhanden'], 503);

try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
    if (!$pdo->query("SELECT 1 FROM sqlite_master WHERE name = 'stop_trips'")->fetchColumn()) {
        respond(['error' => 'Die Datenbank kennt noch keine Betriebspunkte. Bitte den GTFS-Import neu ausführen.'], 503);
    }
    // route_desc (Gattung) gibt es erst in Datenbanken, die mit dem aktuellen Import gebaut wurden
    $tripCols = array_column($pdo->query('PRAGMA table_info(trips)')->fetchAll(), 'name');
    $descCol = in_array('route_desc', $tripCols, true) ? 't.route_desc' : "'' AS route_desc";
    $window = $pdo->query('SELECT MIN(date) AS f, MAX(date) AS t FROM service_dates')->fetch();
    $iso = fn($d) => preg_replace('/^(\d{4})(\d\d)(\d\d)$/', '$1-$2-$3', (string)$d);
    $windowOut = ['from' => $iso($window['f']), 'to' => $iso($window['t'])];

    $agencies = [];
    foreach ($pdo->query('SELECT agency_id, agency_name FROM agencies') as $a) $agencies[$a['agency_id']] = $a['agency_name'];
    $labelStmt = $pdo->prepare('SELECT label FROM platforms WHERE base = ? AND track = ?');
    $labels = [];
    $trackLabel = function (string $base, string $track) use ($labelStmt, &$labels): string {
        if ($track === '') return '';
        $key = $base . '|' . $track;
        if (!isset($labels[$key])) {
            $labelStmt->execute([$base, $track]);
            $label = $labelStmt->fetchColumn();
            $labels[$key] = $label ?: (str_contains($track, ':') ? explode(':', $track, 2)[1] : $track);
        }
        return $labels[$key];
    };

    // Namensvorschläge
    $q = trim((string)($_GET['q'] ?? ''));
    if ($q !== '') {
        $stmt = $pdo->prepare('SELECT DISTINCT n.name FROM stop_names n WHERE n.name LIKE ?
            AND EXISTS (SELECT 1 FROM stop_trips s WHERE s.base = n.base)
            ORDER BY n.name LIKE ? DESC, length(n.name), n.name LIMIT 12');
        $stmt->execute(['%' . $q . '%', $q . '%']);
        $names = $stmt->fetchAll(PDO::FETCH_COLUMN);
        $check = $pdo->prepare('SELECT 1 FROM stop_names n JOIN stop_trips s ON s.base = n.base WHERE n.name = ? LIMIT 1');
        $matches = [];
        foreach (array_slice((array)($_GET['exact'] ?? []), 0, 10) as $name) {
            $check->execute([(string)$name]);
            if ($check->fetchColumn()) $matches[] = (string)$name;
        }
        respond(['matches' => $matches, 'names' => array_values(array_diff($names, $matches))]);
    }

    $date = (string)($_GET['date'] ?? '');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) respond(['error' => 'date (JJJJ-MM-TT) fehlt'], 400);

    // Eine Fahrt mit allen Halten
    $sjyid = trim((string)($_GET['sjyid'] ?? ''));
    $id = (string)($_GET['id'] ?? '');
    if ($sjyid !== '' || $id !== '') {
        $cols = 't.rowid AS id, t.trip_short_name, t.destination, t.sjyid, t.agency_id, t.route_short_name, t.route_type, ' . $descCol . ', t.sig_detail';
        if ($sjyid !== '') {
            $stmt = $pdo->prepare("SELECT $cols FROM trips t JOIN service_dates d ON d.service_id = t.service_id AND d.date = ? WHERE t.sjyid = ? LIMIT 1");
            $stmt->execute([(int)str_replace('-', '', $date), $sjyid]);
        } else {
            $stmt = $pdo->prepare("SELECT $cols FROM trips t JOIN service_dates d ON d.service_id = t.service_id AND d.date = ? WHERE t.rowid = ? LIMIT 1");
            $stmt->execute([(int)str_replace('-', '', $date), (int)$id]);
        }
        $trip = $stmt->fetch();
        if (!$trip) respond(['error' => 'Diese Fahrt verkehrt am gewählten Tag nicht (oder liegt ausserhalb des Importfensters).', 'window' => $windowOut], 404);
        $detail = decodeStops($trip['sig_detail']);
        if (!$detail) respond(['error' => 'Zu dieser Fahrt sind keine Halte gespeichert.'], 404);

        $nameStmt = $pdo->prepare('SELECT name FROM stop_names WHERE base = ?');
        $stops = [];
        foreach ($detail as $s) {
            $nameStmt->execute([(string)$s['id']]);
            $arr = secs($s['arrival']);
            $dep = secs($s['departure']);
            $stops[] = [
                'name' => $nameStmt->fetchColumn() ?: (string)$s['id'],
                'arrival' => hm($arr), 'arrivalDate' => shiftDate($date, intdiv($arr, 86400)),
                'departure' => hm($dep), 'departureDate' => shiftDate($date, intdiv($dep, 86400)),
                'track' => $trackLabel((string)$s['id'], (string)$s['track']),
                'pickup' => ($s['flags'][0] ?? '0') !== '1',
                'dropoff' => ($s['flags'][1] ?? '0') !== '1',
            ];
        }
        respond([
            'date' => $date, 'window' => $windowOut,
            'trip' => [
                'id' => (int)$trip['id'], 'sjyid' => $trip['sjyid'], 'number' => $trip['trip_short_name'],
                'line' => $trip['route_short_name'], 'routeType' => $trip['route_type'], 'routeDesc' => $trip['route_desc'],
                'destination' => $trip['destination'],
                'operator' => $agencies[$trip['agency_id']] ?? '', 'agencyId' => $trip['agency_id'],
            ],
            'stops' => $stops,
        ]);
    }

    // Abfahrts- oder Ankunftstafel
    $station = trim((string)($_GET['station'] ?? ''));
    if ($station === '') respond(['error' => 'station fehlt'], 400);
    $time = preg_match('/^\d{2}:\d{2}$/', (string)($_GET['time'] ?? '')) ? $_GET['time'] : '00:00';
    $mode = ($_GET['mode'] ?? 'dep') === 'arr' ? 'arr' : 'dep';
    $until = preg_match('/^\d{2}:\d{2}$/', (string)($_GET['until'] ?? '')) ? secs($_GET['until'] . ':59') : null;
    $limit = max(1, min($until !== null ? 1500 : 200, (int)($_GET['limit'] ?? 40)));
    $anchor = secs($time . ':00');

    $stmt = $pdo->prepare('SELECT base FROM stop_names WHERE name = ?');
    $stmt->execute([$station]);
    $bases = array_flip($stmt->fetchAll(PDO::FETCH_COLUMN));
    if (!$bases) respond(['error' => 'Betriebspunkt nicht gefunden'], 404);
    $marks = implode(',', array_fill(0, count($bases), '?'));

    // Vortag (Zeiten ab 24:00), gewählter Tag und Folgetag (für Zeiten kurz vor Mitternacht)
    $query = $pdo->prepare("
        SELECT t.rowid AS id, t.trip_short_name, t.destination, t.sjyid, t.agency_id, t.route_short_name, t.route_type, $descCol, t.sig_detail
        FROM stop_trips s
        JOIN trips t ON t.rowid = s.trip
        JOIN service_dates d ON d.service_id = t.service_id AND d.date = ?
        WHERE s.base IN ($marks)
    ");
    $rows = [];
    foreach ([-1, 0, 1] as $offset) {
        $day = shiftDate($date, $offset);
        $query->execute([(int)str_replace('-', '', $day), ...array_map('strval', array_keys($bases))]);
        while ($t = $query->fetch()) {
            $detail = decodeStops($t['sig_detail']);
            $last = count($detail) - 1;
            foreach ($detail as $i => $s) {
                if (!isset($bases[$s['id']])) continue;
                if ($mode === 'dep' && $i === $last) continue;
                if ($mode === 'arr' && $i === 0) continue;
                $arr = secs($s['arrival']);
                $dep = secs($s['departure']);
                $main = $mode === 'dep' ? $dep : $arr;
                $abs = $offset * 86400 + $main;
                $rows[] = [
                    '_t' => $abs,
                    'id' => (int)$t['id'], 'sjyid' => $t['sjyid'], 'number' => $t['trip_short_name'],
                    'line' => $t['route_short_name'], 'routeType' => $t['route_type'], 'routeDesc' => $t['route_desc'],
                    'destination' => $t['destination'],
                    'operator' => $agencies[$t['agency_id']] ?? '', 'agencyId' => $t['agency_id'],
                    'date' => shiftDate($day, intdiv($main, 86400)),
                    'tripDate' => $day,
                    'time' => hm($main),
                    'arrival' => $i === 0 ? '' : hm($arr),
                    'departure' => $i === $last ? '' : hm($dep),
                    'track' => $trackLabel((string)$s['id'], (string)$s['track']),
                    'boarding' => ($s['flags'][0] ?? '0') !== '1',
                    'alighting' => ($s['flags'][1] ?? '0') !== '1',
                ];
            }
        }
    }
    usort($rows, fn($a, $b) => $a['_t'] <=> $b['_t'] ?: strcmp($a['number'], $b['number']));
    $rows = array_values(array_filter($rows, fn($r) => $r['_t'] >= $anchor && ($until === null || $r['_t'] <= $until)));
    $rows = array_slice($rows, 0, $limit);
    foreach ($rows as &$r) unset($r['_t']);
    unset($r);

    respond(['station' => $station, 'date' => $date, 'time' => $time, 'mode' => $mode, 'window' => $windowOut, 'rows' => $rows]);
} catch (Exception $e) {
    respond(['error' => 'Datenbankfehler'], 500);
}
