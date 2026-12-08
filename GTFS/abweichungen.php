<?php
// Abweichungen vom Soll an einem Betriebspunkt (nur Bahn), aus der GTFS-Datenbank.
//   ?q=Lang&exact[]=Langenthal                Namensvorschläge, exact = Namen zum DiDok-Kürzel (zuerst)
//   ?station=Olten&month=2027-01              Anzahl Abweichungen je Tag und Art
//   ?station=Olten&date=2027-01-12            Liste der abweichenden Züge
// Soll = je Zug und Fahrplanjahr der häufigste Stand an diesem Betriebspunkt.

header('Content-Type: application/json; charset=utf-8');

function respond(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// Ab diesem Anteil gilt ein Wochentag als üblich (darunter an den übrigen Tagen: Zusatzzug)
const USUAL_SHARE = 0.75;
const RARE_SHARE = 0.25;

function weekday(int $date): int {
    return (int)DateTimeImmutable::createFromFormat('!Ymd', (string)$date)->format('N');
}

// Stand einer Fahrt am Betriebspunkt: [Ankunft, Abfahrt, Gleis, Halt-ID] oder null (hält nicht)
function atStation(?string $blob, array $bases): ?array {
    if ($blob === null || $blob === '') return null;
    foreach (json_decode(gzuncompress(base64_decode($blob)), true) as $stop) {
        if (isset($bases[$stop['id']])) return [$stop['arrival'], $stop['departure'], $stop['track'], $stop['id']];
    }
    return null;
}

function stateKey(?array $s): string {
    return $s === null ? '-' : $s[0] . '|' . $s[1] . '|' . $s[2];
}

function kinds(?array $soll, ?array $actual): array {
    if ($soll === null && $actual === null) return [];
    if ($soll === null || $actual === null) return ['stops'];
    $kinds = [];
    if ($soll[0] !== $actual[0] || $soll[1] !== $actual[1]) $kinds[] = 'times';
    if ($soll[2] !== $actual[2]) $kinds[] = 'tracks';
    return $kinds;
}

$dbFile = __DIR__ . '/transit.sqlite';
if (!file_exists($dbFile)) respond(['error' => 'GTFS-Datenbank nicht vorhanden'], 503);

try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    if (!$pdo->query("SELECT 1 FROM sqlite_master WHERE name = 'stop_trips'")->fetchColumn()) {
        respond(['error' => 'Die Datenbank kennt noch keine Betriebspunkte. Bitte den GTFS-Import neu ausführen.'], 503);
    }

    $q = trim((string)($_GET['q'] ?? ''));
    if ($q !== '') {
        $stmt = $pdo->prepare('SELECT DISTINCT n.name FROM stop_names n WHERE n.name LIKE ?
            AND EXISTS (SELECT 1 FROM stop_trips s WHERE s.base = n.base)
            ORDER BY n.name LIKE ? DESC, length(n.name), n.name LIMIT 12');
        $stmt->execute(['%' . $q . '%', $q . '%']);
        $names = $stmt->fetchAll(PDO::FETCH_COLUMN);

        // Namen aus dem Kürzel nur anbieten, wenn dort Züge halten
        $check = $pdo->prepare('SELECT 1 FROM stop_names n JOIN stop_trips s ON s.base = n.base WHERE n.name = ? LIMIT 1');
        $matches = [];
        foreach (array_slice((array)($_GET['exact'] ?? []), 0, 10) as $name) {
            $check->execute([(string)$name]);
            if ($check->fetchColumn()) $matches[] = (string)$name;
        }
        respond(['matches' => $matches, 'names' => array_values(array_diff($names, $matches))]);
    }

    $station = trim((string)($_GET['station'] ?? ''));
    $date = (string)($_GET['date'] ?? '');
    $month = (string)($_GET['month'] ?? '');
    $wantDate = preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ? (int)str_replace('-', '', $date) : null;
    $wantMonth = preg_match('/^\d{4}-\d{2}$/', $month) ? (int)str_replace('-', '', $month) : null;
    if ($station === '' || ($wantDate === null && $wantMonth === null)) respond(['error' => 'station und date oder month nötig'], 400);

    $stmt = $pdo->prepare('SELECT base FROM stop_names WHERE name = ?');
    $stmt->execute([$station]);
    $bases = array_flip($stmt->fetchAll(PDO::FETCH_COLUMN));
    if (!$bases) respond(['error' => 'Betriebspunkt nicht gefunden'], 404);
    $marks = implode(',', array_fill(0, count($bases), '?'));

    // Alle Fahrten der Züge, die hier mindestens einmal halten, auch die Varianten ohne diesen Halt
    $stmt = $pdo->prepare("
        WITH fam AS (
            SELECT DISTINCT t.feed, t.trip_short_name, t.agency_id, t.route_id, t.direction_id
            FROM stop_trips s JOIN trips t ON t.rowid = s.trip
            WHERE s.base IN ($marks)
        )
        SELECT t.feed, t.trip_short_name, t.agency_id, t.route_id, t.direction_id,
               t.sjyid, t.destination, t.service_id, t.sig_detail
        FROM fam f JOIN trips t ON t.trip_short_name = f.trip_short_name AND t.agency_id = f.agency_id
             AND t.route_id = f.route_id AND t.direction_id = f.direction_id AND t.feed = f.feed
    ");
    $stmt->execute(array_map('strval', array_keys($bases)));

    $serviceDates = $pdo->prepare('SELECT date FROM service_dates WHERE service_id = ?');
    $dateCache = [];
    $families = [];
    while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
        $sid = $row['service_id'];
        if (!isset($dateCache[$sid])) {
            $serviceDates->execute([$sid]);
            $dateCache[$sid] = $serviceDates->fetchAll(PDO::FETCH_COLUMN);
        }
        $key = implode("\0", [$row['feed'], $row['trip_short_name'], $row['agency_id'], $row['route_id'], $row['direction_id']]);
        $state = atStation($row['sig_detail'], $bases);
        $variant = ['state' => $state, 'key' => stateKey($state), 'sjyid' => $row['sjyid'],
            'number' => $row['trip_short_name'], 'destination' => $row['destination']];
        foreach ($dateCache[$sid] as $d) $families[$key]['days'][(int)$d][$variant['key']] = $variant;
        $families[$key]['feed'] = $row['feed'];
    }

    // Zeitraum je Feed, für die Wochentagsregel
    $feedDates = [];
    foreach ($pdo->query('SELECT DISTINCT t.feed, d.date FROM (SELECT DISTINCT feed, service_id FROM trips) t
        JOIN service_dates d ON d.service_id = t.service_id', PDO::FETCH_NUM) as [$feed, $d]) {
        $feedDates[$feed][(int)$d] = weekday((int)$d);
    }
    $window = $pdo->query('SELECT MIN(date), MAX(date) FROM service_dates')->fetch(PDO::FETCH_NUM);

    $days = [];
    $trains = [];
    $wanted = fn(int $d) => $wantDate !== null ? $d === $wantDate : intdiv($d, 100) === $wantMonth;
    $add = function (int $d, array $found, ?array $soll, ?array $actual, array $variant) use (&$days, &$trains, $wantDate) {
        foreach ($found as $kind) $days[$d][$kind] = ($days[$d][$kind] ?? 0) + 1;
        if ($wantDate !== null) {
            $trains[] = ['number' => $variant['number'], 'destination' => $variant['destination'],
                'sjyid' => $variant['sjyid'], 'kinds' => $found, 'soll' => $soll, 'actual' => $actual];
        }
    };

    foreach ($families as $family) {
        // Soll: häufigster Stand über alle Verkehrstage dieses Fahrplanjahres
        $counts = [];
        $samples = [];
        $perWeekday = [];
        foreach ($family['days'] as $d => $variants) {
            foreach ($variants as $k => $v) {
                $counts[$k] = ($counts[$k] ?? 0) + 1;
                $samples[$k] = $v;
            }
            $wd = weekday($d);
            $perWeekday[$wd] = ($perWeekday[$wd] ?? 0) + 1;
        }
        arsort($counts);
        $sollSample = $samples[array_key_first($counts)];
        $soll = $sollSample['state'];

        $total = array_count_values($feedDates[$family['feed']] ?? []);
        foreach ($feedDates[$family['feed']] ?? [] as $d => $wd) {
            if (!$wanted($d)) continue;
            $share = ($perWeekday[$wd] ?? 0) / $total[$wd];
            if (!isset($family['days'][$d])) {
                if ($soll !== null && $share >= USUAL_SHARE) $add($d, ['missing'], $soll, null, $sollSample);
                continue;
            }
            $variants = $family['days'][$d];
            $v = $variants[array_key_first($counts)] ?? reset($variants);
            $found = kinds($soll, $v['state']);
            if ($v['state'] !== null && $share < RARE_SHARE) array_unshift($found, 'extra');
            if ($found) $add($d, $found, $soll, $v['state'], $v);
        }
    }

    // Kundentext der Gleise
    if ($wantDate !== null) {
        $label = $pdo->prepare('SELECT label FROM platforms WHERE base = ? AND track = ?');
        foreach ($trains as &$train) {
            foreach (['soll', 'actual'] as $side) {
                $s = $train[$side];
                if ($s === null) continue;
                $label->execute([(string)$s[3], $s[2]]);
                $short = str_contains($s[2], ':') ? explode(':', $s[2], 2)[1] : $s[2];
                $train[$side] = ['arrival' => substr($s[0], 0, 5), 'departure' => substr($s[1], 0, 5),
                    'track' => (string)($label->fetchColumn() ?: $short)];
            }
        }
        unset($train);
        $time = fn($t) => ($t['soll'] ?? $t['actual'])['departure'] ?? '';
        usort($trains, fn($a, $b) => strcmp($time($a), $time($b)));
    }

    $out = [];
    foreach ($days as $d => $count) $out[preg_replace('/^(\d{4})(\d\d)(\d\d)$/', '$1-$2-$3', (string)$d)] = $count;
    $iso = fn($d) => $d ? preg_replace('/^(\d{4})(\d\d)(\d\d)$/', '$1-$2-$3', (string)$d) : null;
    respond(['station' => $station, 'window' => ['from' => $iso($window[0]), 'to' => $iso($window[1])],
        'days' => (object)$out, 'trains' => $trains]);
} catch (Exception $e) {
    respond(['error' => 'Datenbankfehler'], 500);
}
