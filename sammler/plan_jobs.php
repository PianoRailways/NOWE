<?php
// Plant API-Jobs für einen Betriebstag. Es wird nichts gesendet, nur die Queue gefüllt.
//
//   php plan_jobs.php --date=2026-12-15                       Endbahnhöfe der Region (aus dem GTFS)
//   php plan_jobs.php --date=2026-12-15 --stations=8508000,8508003
//   php plan_jobs.php --date=2026-12-15 --from=05:00 --until=25:00 --n=25 --priority=5
//   php plan_jobs.php --date=2026-12-15 --trip-info=8508000   TripInfo für alle Fahrten ab/bis dieser Station
//
// Pro Station und Tag gibt es einen StopEvent-Job. Ist die Seite voll, hängt der Worker die nächste an.
// Ein StopEvent-Request liefert 25 Abfahrten samt allen Halten davor und danach, das ist die sparsamste Art,
// an Fahrpläne und Folgefahrten zu kommen.

require __DIR__ . '/lib/queue.php';

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }

$o = getopt('', ['force', 'formation', 'date:', 'stations:', 'from:', 'until:', 'n:', 'priority:', 'max-pages:', 'trip-info:']);
if (empty($o['date'])) { fwrite(STDERR, "--date=YYYY-MM-DD fehlt.\n"); exit(2); }
$day = parseDateArg($o['date']);
$pdo = db();

// OJP liefert für vergangene Tage keine Fahrten mehr. Dort nur mit --force planen.
if ($day < (int)date('Ymd') && !isset($o['formation']) && !isset($o['force'])) {
    fwrite(STDERR, "Betriebstag $day liegt in der Vergangenheit, OJP liefert dafür nichts. Fahrplan und Folgefahrten kommen dann aus dem GTFS\n"
        . "(gtfs_import.php --from=... --to=...) und aus bereits gesammelten API-Daten. Mit --force trotzdem planen.\n");
    exit(3);
}

$from = gtfsTime(($o['from'] ?? '04:00') . ':00') ?? 14400;
$until = gtfsTime(($o['until'] ?? '26:00') . ':00') ?? 93600;
$n = (int)($o['n'] ?? 25);
$prio = (int)($o['priority'] ?? 0);
$maxPages = (int)($o['max-pages'] ?? 12);

if (isset($o['formation'])) {
    // Pro Bahn-Fahrt mit Halt in der Region ein Formation-Request (liefert Fahrzeug-Umlauf: vorher/nachher)
    $st = $pdo->prepare('SELECT DISTINCT t.short_name, t.agency_id FROM trip t
        JOIN service_date d ON d.service_id = t.service_id
        WHERE d.date = ? AND t.short_name <> "" AND EXISTS (
            SELECT 1 FROM trip_stop s JOIN station x ON x.station_id = s.station_id WHERE s.trip_id = t.trip_id AND x.in_region = 1)');
    $st->execute([$day]);
    $added = 0; $total = 0;
    foreach ($st->fetchAll() as $r) {
        $total++;
        $c = formationCandidates($r['agency_id']);
        $first = array_shift($c);
        $p = ['train' => $r['short_name'], 'day' => $day, 'evu' => $first, 'evus' => $c];
        if (enqueue($pdo, 'formation', "fo:{$r['short_name']}:$day:$first", $p, $prio ?: 3)) $added++;
    }
    out("$total Zugnummern, $added neue Formation-Jobs (Betreiber-Reihenfolge nach agency, sonst Fallback).");
    exit(0);
}

if (!empty($o['trip-info'])) {
    $st = $pdo->prepare('SELECT DISTINCT t.sjyid FROM trip t
        JOIN service_date d ON d.service_id = t.service_id
        JOIN trip_stop s ON s.trip_id = t.trip_id
        WHERE d.date = ? AND s.station_id = ? AND t.sjyid <> ""');
    $added = 0;
    foreach (explode(',', $o['trip-info']) as $stn) {
        $st->execute([$day, stationFromRef(trim($stn))]);
        foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $sjy) {
            if (enqueue($pdo, 'trip_info', "ti:$sjy:$day", ['sjyid' => $sjy, 'day' => $day], $prio)) $added++;
        }
    }
    out("$added TripInfo-Jobs geplant.");
    exit(0);
}

if (!empty($o['stations'])) {
    $stations = array_filter(array_map(fn($s) => stationFromRef(trim($s)), explode(',', $o['stations'])));
} else {
    // Endbahnhöfe in der Region: dort wechseln Züge ihre Nummer, dort suchen wir Folgefahrten
    $stations = $pdo->prepare('SELECT DISTINCT st FROM (
            SELECT t.first_station st FROM trip t JOIN service_date d ON d.service_id = t.service_id WHERE d.date = ?
            UNION
            SELECT t.last_station st FROM trip t JOIN service_date d ON d.service_id = t.service_id WHERE d.date = ?
        ) x JOIN station s ON s.station_id = x.st WHERE s.in_region = 1 ORDER BY st');
    $stations->execute([$day, $day]);
    $stations = $stations->fetchAll(PDO::FETCH_COLUMN);
}
if (!$stations) { fwrite(STDERR, "Keine Stationen gefunden. GTFS-Import gelaufen und Region gesetzt?\n"); exit(1); }

$added = 0;
foreach ($stations as $stn) {
    $params = ['station' => $stn, 'day' => $day, 'from' => $from, 'until' => $until, 'n' => $n, 'page' => 1, 'max_pages' => $maxPages];
    if (enqueue($pdo, 'stop_events', sprintf('se:%s:%d:%d:%d', $stn, $day, $from, $n), $params, $prio)) $added++;
}
out(sprintf('%d Stationen, %d neue Jobs. Pro Station höchstens %d Seiten, also bis zu %d Requests.',
    count($stations), $added, $maxPages, count($stations) * $maxPages));
