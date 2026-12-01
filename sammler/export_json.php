<?php
// Exportiert die Fahrten eines Betriebstags als JSON, neutral und vollständig:
// Halte mit Zeit und Gleis, Folgefahrt und Vorgänger, Durchfahrtszeiten (sobald vorhanden).
// Daraus lässt sich das Format des Simulators erzeugen, ohne dass nochmals Daten geholt werden müssen.
//
//   php export_json.php --date=2026-12-15 [--out=export.json] [--all]
//
// Ohne --all kommen nur Fahrten, die mindestens einen Halt in der Region haben.

require __DIR__ . '/lib/trips.php';

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }

$o = getopt('', ['date:', 'out:', 'all']);
if (empty($o['date'])) { fwrite(STDERR, "--date=YYYY-MM-DD fehlt.\n"); exit(2); }
$day = parseDateArg($o['date']);
$pdo = db();

$trips = loadDayTrips($pdo, $day);
$region = array_flip($pdo->query('SELECT station_id FROM station WHERE in_region = 1')->fetchAll(PDO::FETCH_COLUMN));
$agencies = $pdo->query('SELECT agency_id, name FROM agency')->fetchAll(PDO::FETCH_KEY_PAIR);

$succ = []; $pred = [];
foreach ($pdo->query('SELECT * FROM succession WHERE op_day = ' . $day) as $r) {
    $succ[$r['from_key']] = $r;
    $pred[$r['to_key']] = $r;
}
$passes = [];
foreach ($pdo->query('SELECT * FROM trip_pass') as $r) $passes[$r['trip_key']][] = $r;

function ref(array $trips, array $r, string $otherKey): array {
    $t = $trips[$r[$otherKey]] ?? null;
    return [
        'key' => $r[$otherKey],
        'number' => $t['number'] ?? null,
        'station' => $r['station_id'],
        'gap_min' => (int)round($r['gap'] / 60),
        'score' => (int)$r['score'],
        'same_platform' => (bool)$r['same_platform'],
        'api_seen' => (bool)$r['api_seen'],
        'ambiguous' => (bool)$r['ambiguous'],
    ];
}

$trains = [];
foreach ($trips as $t) {
    $stops = loadTripStops($pdo, $t, $day);
    if (!isset($o['all'])) {
        $touch = false;
        foreach ($stops as $s) if (isset($region[$s['station_id']])) { $touch = true; break; }
        if ($region && !$touch) continue;
    }
    $key = $t['key'];
    $trains[] = [
        'key' => $key,
        'source' => $t['source'],
        'number' => $t['number'],
        'line' => $t['line'],
        'category' => $t['category'],
        'operator' => $agencies[$t['agency_id']] ?? $t['agency_id'],
        'destination' => $t['destination'],
        'sjyid' => $t['sjyid'],
        'api_seen' => (bool)$t['api_seen'],
        'stops' => array_map(fn($s) => [
            'station' => $s['station_id'],
            'name' => $s['name'],
            'arr' => fmtTime($s['arr']),
            'dep' => fmtTime($s['dep']),
            'platform' => $s['platform'] !== '' ? $s['platform'] : null,
            'halt' => $s['halt'],
        ], $stops),
        'passes' => array_map(fn($p) => [
            'after_seq' => (int)$p['after_seq'], 'station' => $p['station_id'], 'time' => fmtTime($p['t']), 'source' => $p['source'],
        ], $passes[$key] ?? []),
        'successor' => isset($succ[$key]) ? ref($trips, $succ[$key], 'to_key') : null,
        'predecessor' => isset($pred[$key]) ? ref($trips, $pred[$key], 'from_key') : null,
    ];
}
usort($trains, fn($a, $b) => strcmp($a['stops'][0]['dep'] ?? '', $b['stops'][0]['dep'] ?? ''));

$json = json_encode([
    'date' => sprintf('%04d-%02d-%02d', intdiv($day, 10000), intdiv($day % 10000, 100), $day % 100),
    'generated' => date('c'),
    'trains' => $trains,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);

if (!empty($o['out'])) {
    file_put_contents($o['out'], $json);
    out(count($trains) . ' Fahrten nach ' . $o['out'] . ' geschrieben.');
} else {
    echo $json, PHP_EOL;
}
