<?php
// Baut ein kleines, synthetisches Netz zum Testen: GTFS-ZIPs, region.json und die Daten für die Mock-API.
// php make_fixture.php <Zielordner>

if (PHP_SAPI !== 'cli') exit;
$dir = $argv[1] ?? sys_get_temp_dir() . '/sammler_fx';
@mkdir($dir, 0775, true);

$stations = [
    '8500001' => 'Aaberg', '8500002' => 'Bachtal', '8500003' => 'Cella', '8500009' => 'Xenia',
];

// Fahrten: [Nummer, Linie, Agency, Richtung, Start in Minuten, [[Station, Min ab Start, Gleis], ...], Service]
$trips = [];
$add = function ($num, $line, $agency, $startMin, $stops, $service = 'DAILY', $type = 100) use (&$trips) {
    $trips[] = compact('num', 'line', 'agency', 'startMin', 'stops', 'service', 'type');
};
// S1 Aaberg - Bachtal - Cella, alle 30 Minuten, dazu die Rückfahrt 8 Minuten nach Ankunft
for ($i = 0; $i < 6; $i++) {
    $t = 360 + $i * 30;
    $add(1000 + $i * 2, 'S1', '11', $t, [['8500001', 0, '1'], ['8500002', 10, '1'], ['8500003', 20, '2']]);
    $retPlat = $i === 3 ? '1' : '2';           // eine Rückfahrt von anderem Gleis
    $add(1001 + $i * 2, 'S1', '11', $t + 28, [['8500003', 0, $retPlat], ['8500002', 10, '2'], ['8500001', 20, '2']]);
}
// Durchgehender IC von Xenia, endet in Cella, Rückfahrt anderer Betreiber auf demselben Gleis
$add(500, 'IC1', '22', 400, [['8500009', 0, '3'], ['8500001', 20, '3'], ['8500003', 45, '1']]);
$add(501, 'IC1', '22', 458, [['8500003', 0, '1'], ['8500001', 25, '3'], ['8500009', 45, '3']]);
// Nur freitags
$add(1099, 'S1', '11', 700, [['8500001', 0, '1'], ['8500002', 10, '1'], ['8500003', 20, '2']], 'FRI');
// Bus durch die Region (muss rausgefiltert werden)
$add(9001, '71', '33', 420, [['8500001', 0, 'A'], ['8500002', 8, 'B']], 'DAILY', 700);

$services = ['DAILY' => '1111111', 'FRI' => '0000100'];

function csv(array $rows): string {
    $fp = fopen('php://temp', 'w+');
    foreach ($rows as $r) fputcsv($fp, $r, ',', '"', '');
    rewind($fp);
    return stream_get_contents($fp);
}
function hms(int $min): string { return sprintf('%02d:%02d:00', intdiv($min, 60), $min % 60); }

foreach (['fp2026' => 'j26', 'fp2027' => 'j27'] as $feed => $yy) {
    $zip = new ZipArchive();
    $file = "$dir/$feed.zip";
    @unlink($file);
    $zip->open($file, ZipArchive::CREATE);

    $zip->addFromString('agency.txt', csv([
        ['agency_id', 'agency_name', 'agency_url', 'agency_timezone'],
        ['11', 'Testbahn AG', 'http://x', 'Europe/Zurich'], ['22', 'Fernverkehr AG', 'http://x', 'Europe/Zurich'], ['33', 'Testbus', 'http://x', 'Europe/Zurich'],
    ]));
    $rows = [['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'location_type', 'parent_station']];
    foreach ($stations as $id => $name) {
        $rows[] = ["Parent$id", $name, 47.0, 8.0, 1, ''];
        foreach (['1', '2', '3', 'A', 'B'] as $pl) $rows[] = ["$id:0:$pl", $name, 47.0, 8.0, 0, "Parent$id"];
    }
    $zip->addFromString('stops.txt', csv($rows));
    $zip->addFromString('routes.txt', csv([
        ['route_id', 'agency_id', 'route_short_name', 'route_type'],
        ['R_S1', '11', 'S1', 100], ['R_IC1', '22', 'IC1', 102], ['R_71', '33', '71', 700],
    ]));
    $zip->addFromString('calendar.txt', csv(array_merge(
        [['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date']],
        array_map(fn($k, $v) => array_merge([$k], str_split($v), ['20250101', '20271231']), array_keys($services), $services)
    )));
    $zip->addFromString('calendar_dates.txt', csv([
        ['service_id', 'date', 'exception_type'],
        ['DAILY', '20261225', 2],    // Weihnachten fällt aus
    ]));

    $tr = [['route_id', 'service_id', 'trip_id', 'trip_headsign', 'trip_short_name', 'direction_id', 'original_trip_id']];
    $st = [['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence', 'pickup_type', 'drop_off_type']];
    foreach ($trips as $t) {
        $route = ['S1' => 'R_S1', 'IC1' => 'R_IC1', '71' => 'R_71'][$t['line']];
        $tid = "TA-{$t['num']}-$yy";
        $last = end($t['stops']);
        $tr[] = [$route, $t['service'], $tid, $stations[$last[0]], $t['num'], 0, "ojp:11:{$t['num']}:$yy"];
        foreach ($t['stops'] as $i => $s) {
            $time = hms($t['startMin'] + $s[1]);
            $st[] = [$tid, $time, $time, "{$s[0]}:0:{$s[2]}", $i + 1, 0, 0];
        }
    }
    $zip->addFromString('trips.txt', csv($tr));
    $zip->addFromString('stop_times.txt', csv($st));
    $zip->close();
}

file_put_contents("$dir/region.json", json_encode(['stations' => ['8500001' => 'Aaberg', '8500002' => 'Bachtal', '8500003' => 'Cella']]));

// Mock-API: gleiche Fahrten für den 15.12.2026 (Dienstag), dazu eine Fahrt, die nur die API kennt
$mock = [];
foreach ($trips as $t) {
    if ($t['type'] !== 100 || $t['service'] !== 'DAILY') continue;
    $calls = [];
    foreach ($t['stops'] as $s) {
        $m = $t['startMin'] + $s[1];
        $calls[] = ['station' => $s[0], 'name' => $stations[$s[0]], 'platform' => $s[2], 'arr' => $m * 60, 'dep' => $m * 60];
    }
    $mock[] = [
        'sjyid' => "ojp:11:{$t['num']}:j27", 'number' => (string)$t['num'], 'line' => $t['line'],
        'category' => $t['line'][0] === 'I' ? 'IC' : 'S', 'operator' => 'ojp:' . $t['agency'],
        'destination' => $stations[end($t['stops'])[0]], 'calls' => $calls,
    ];
}
// Sonderzug, nur in der API: startet in Cella um 08:40 auf Gleis 2
$mock[] = [
    'sjyid' => 'ojp:11:7777:j27', 'number' => '7777', 'line' => 'S1', 'category' => 'S', 'operator' => 'ojp:11',
    'destination' => 'Aaberg', 'calls' => [
        ['station' => '8500003', 'name' => 'Cella', 'platform' => '2', 'arr' => null, 'dep' => 520 * 60],
        ['station' => '8500002', 'name' => 'Bachtal', 'platform' => '2', 'arr' => 530 * 60, 'dep' => 531 * 60],
        ['station' => '8500001', 'name' => 'Aaberg', 'platform' => '2', 'arr' => 540 * 60, 'dep' => null],
    ],
];
// Formation: Fahrzeug-Umlauf. Wende in Cella (out -> ret), Rückfahrt in Aaberg wird zur übernächsten Hinfahrt.
// 1006 fährt danach als Dienstzug 32100 weg, der nicht im Fahrplan steht. IC 500/501 gibt es nur beim Betreiber BLSP (Fallback-Test).
$form = [];
$jy = fn($n) => "ojp:11:$n:j27";
for ($i = 0; $i < 6; $i++) {
    $out = 1000 + $i * 2; $ret = $out + 1;
    if ($out !== 1006) { $form[$out]['N'] = [$ret, $jy($ret)]; $form[$ret]['V'] = [$out, $jy($out)]; }
    else { $form[$out]['N'] = [32100, '']; $form[$ret]['V'] = [32100, '']; }
    if ($i + 2 < 6) { $nextOut = 1000 + ($i + 2) * 2; $form[$ret]['N'] = [$nextOut, $jy($nextOut)]; $form[$nextOut]['V'] = [$ret, $jy($ret)]; }
}
$form[500]['N'] = [501, $jy(501)]; $form[501]['V'] = [500, $jy(500)];
file_put_contents("$dir/mock_timetable.json", json_encode(['day' => 20261215, 'services' => $mock, 'formation' => $form, 'only_evu' => ['500' => 'BLSP', '501' => 'BLSP']]));
echo "Fixture in $dir\n";
