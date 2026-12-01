<?php
// Mock für die OJP-API, nur zum Testen. Start: php -S 127.0.0.1:8099 mock_ojp.php (Env MOCK_DIR=<fixture>)
// Hält ein Limit pro Minute ein und antwortet sonst mit 429.

date_default_timezone_set('Europe/Zurich');
$dir = getenv('MOCK_DIR') ?: sys_get_temp_dir() . '/sammler_fx';
$limit = (int)(getenv('MOCK_LIMIT_MIN') ?: 50);
$stateFile = $dir . '/mock_calls.json';

// Formation API (GET)
if (isset($_GET['trainNumber'])) {
    $d = json_decode(file_get_contents($dir . '/mock_timetable.json'), true);
    file_put_contents($dir . '/mock_formation.log', $_GET['trainNumber'] . ' ' . ($_GET['evu'] ?? '') . "\n", FILE_APPEND);
    $num = $_GET['trainNumber'];
    $need = $d['only_evu'][$num] ?? 'SBBP';
    if (!isset($d['formation'][$num]) || ($_GET['evu'] ?? '') !== $need) { http_response_code(404); echo json_encode(['error' => ['message' => 'not found']]); exit; }
    $veh = ['vehicleProperties' => ['vehicleNumber' => 'RABe-' . $num, 'vehicleRelation' => []]];
    foreach (['V' => 'previousVehicleJourney', 'N' => 'nextVehicleJourney'] as $k => $f) {
        if (!isset($d['formation'][$num][$k])) continue;
        [$rn, $rj] = $d['formation'][$num][$k];
        $veh['vehicleProperties']['vehicleRelation'][$f] = [
            'journeyMetaInformation' => ['SJYID' => $rj, 'operationDate' => $_GET['operationDate']],
            'trainMetaInformation' => ['trainNumber' => $rn, 'toCode' => '0011'],
        ];
    }
    header('Content-Type: application/json');
    echo json_encode(['journeyMetaInformation' => ['sjyid' => 'ojp:11:' . $num . ':j27', 'operationDate' => $_GET['operationDate']],
        'formations' => [['formationVehicles' => [$veh]]]]);
    exit;
}

$calls = is_file($stateFile) ? json_decode(file_get_contents($stateFile), true) : [];
$now = microtime(true);
$calls = array_values(array_filter($calls, fn($t) => $t > $now - 60));
if (count($calls) >= $limit) {
    http_response_code(429);
    header('Retry-After: 5');
    echo 'rate limit';
    file_put_contents($dir . '/mock_429.count', (int)@file_get_contents($dir . '/mock_429.count') + 1);
    exit;
}
$calls[] = $now;
file_put_contents($stateFile, json_encode($calls));
file_put_contents($dir . '/mock_total.count', (int)@file_get_contents($dir . '/mock_total.count') + 1);

$body = file_get_contents('php://input');
$data = json_decode(file_get_contents($dir . '/mock_timetable.json'), true);
$day = $data['day'];

if (!preg_match('~<StopPlaceRef>ch:1:sloid:(\d+)</StopPlaceRef>~', $body, $m)) { http_response_code(400); echo 'kein StopPlaceRef'; exit; }
$station = '85' . str_pad($m[1], 5, '0', STR_PAD_LEFT);
preg_match('~<DepArrTime>([^<]+)</DepArrTime>~', $body, $m);
$from = (new DateTimeImmutable($m[1]));
preg_match('~<NumberOfResults>(\d+)~', $body, $m);
$n = (int)$m[1];

$base = DateTimeImmutable::createFromFormat('!Ymd', (string)$day, new DateTimeZone('Europe/Zurich'));
$utc = fn(int $sec) => $base->modify('+' . intdiv($sec, 86400) . ' days')->setTime(intdiv($sec % 86400, 3600), intdiv($sec % 3600, 60), 0)
    ->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');

$hits = [];
foreach ($data['services'] as $s) {
    foreach ($s['calls'] as $i => $c) {
        if ($c['station'] !== $station || $c['dep'] === null) continue;
        if (new DateTimeImmutable($utc($c['dep'])) < $from) continue;
        $hits[] = [$c['dep'], $s, $i];
    }
}
usort($hits, fn($a, $b) => $a[0] <=> $b[0]);
$hits = array_slice($hits, 0, $n);

function callXml(string $tag, array $c, $utc): string {
    $x = "<$tag><CallAtStop><siri:StopPointRef>ch:1:sloid:" . ltrim(substr($c['station'], 2), '0') . ":0:" . $c['platform'] . "</siri:StopPointRef>"
       . "<StopPointName><Text>{$c['name']}</Text></StopPointName>"
       . "<PlannedQuay><Text>{$c['platform']}</Text></PlannedQuay>";
    if ($c['arr'] !== null && $tag !== 'ThisCall') $x .= '<ServiceArrival><TimetabledTime>' . $utc($c['arr']) . '</TimetabledTime></ServiceArrival>';
    if ($c['dep'] !== null) $x .= '<ServiceDeparture><TimetabledTime>' . $utc($c['dep']) . '</TimetabledTime></ServiceDeparture>';
    return $x . "</CallAtStop></$tag>";
}

$out = '<?xml version="1.0" encoding="UTF-8"?><OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPResponse><siri:ServiceDelivery><OJPStopEventDelivery>';
foreach ($hits as [$dep, $s, $idx]) {
    $out .= '<StopEventResult><StopEvent>';
    foreach ($s['calls'] as $i => $c) {
        if ($i < $idx) $out .= callXml('PreviousCall', $c, $utc);
    }
    $out .= callXml('ThisCall', $s['calls'][$idx], $utc);
    foreach ($s['calls'] as $i => $c) {
        if ($i > $idx) $out .= callXml('OnwardCall', $c, $utc);
    }
    $out .= '<Service><OperatingDayRef>' . sprintf('%04d-%02d-%02d', intdiv($day, 10000), intdiv($day % 10000, 100), $day % 100) . '</OperatingDayRef>'
          . '<JourneyRef>' . $s['sjyid'] . '</JourneyRef><PublicCode>' . $s['line'] . '</PublicCode><TrainNumber>' . $s['number'] . '</TrainNumber>'
          . '<ProductCategory><ShortName><Text>' . $s['category'] . '</Text></ShortName></ProductCategory>'
          . '<siri:OperatorRef>' . $s['operator'] . '</siri:OperatorRef>'
          . '<DestinationText><Text>' . $s['destination'] . '</Text></DestinationText></Service>';
    $out .= '</StopEvent></StopEventResult>';
}
$out .= '</OJPStopEventDelivery></siri:ServiceDelivery></OJPResponse></OJP>';
header('Content-Type: application/xml');
echo $out;
