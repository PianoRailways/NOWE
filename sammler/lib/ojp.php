<?php
// OJP 2.0: Requests bauen, senden, Antworten lesen

require_once __DIR__ . '/core.php';

function xmlEsc(string $s): string { return htmlspecialchars($s, ENT_XML1 | ENT_QUOTES, 'UTF-8'); }

function ojpEnvelope(string $inner): string {
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $ref = xmlEsc((string)cfg('requestor_ref'));
    return '<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0">
  <OJPRequest>
    <siri:ServiceRequest>
      <siri:RequestTimestamp>' . $now . '</siri:RequestTimestamp>
      <siri:RequestorRef>' . $ref . '</siri:RequestorRef>
      ' . $inner . '
    </siri:ServiceRequest>
  </OJPRequest>
</OJP>';
}

// Abfahrten ab einem Zeitpunkt, mit allen Halten davor und danach
function ojpStopEventRequest(string $stopRef, string $utcIso, int $n): string {
    $now = gmdate('Y-m-d\TH:i:s\Z');
    return ojpEnvelope('<OJPStopEventRequest>
        <siri:RequestTimestamp>' . $now . '</siri:RequestTimestamp>
        <Location>
          <PlaceRef><StopPlaceRef>' . xmlEsc($stopRef) . '</StopPlaceRef></PlaceRef>
          <DepArrTime>' . $utcIso . '</DepArrTime>
        </Location>
        <Params>
          <NumberOfResults>' . $n . '</NumberOfResults>
          <StopEventType>departure</StopEventType>
          <IncludePreviousCalls>true</IncludePreviousCalls>
          <IncludeOnwardCalls>true</IncludeOnwardCalls>
          <IncludeOperatingDays>false</IncludeOperatingDays>
        </Params>
      </OJPStopEventRequest>');
}

function ojpTripInfoRequest(string $journeyRef, int $opDay): string {
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $day = sprintf('%04d-%02d-%02d', intdiv($opDay, 10000), intdiv($opDay % 10000, 100), $opDay % 100);
    return ojpEnvelope('<OJPTripInfoRequest>
        <siri:RequestTimestamp>' . $now . '</siri:RequestTimestamp>
        <JourneyRef>' . xmlEsc($journeyRef) . '</JourneyRef>
        <OperatingDayRef>' . $day . '</OperatingDayRef>
        <Params>
          <IncludeCalls>true</IncludeCalls>
          <IncludeService>true</IncludeService>
          <IncludeTrackProjection>false</IncludeTrackProjection>
          <IncludePlacesContext>false</IncludePlacesContext>
          <IncludeSituationsContext>false</IncludeSituationsContext>
        </Params>
      </OJPTripInfoRequest>');
}

// Ein Request. Rückgabe: [http, body, ms, retryAfter]
function ojpPost(string $xml): array {
    $ch = curl_init(cfg('api_url'));
    $headers = ['Content-Type: application/xml', 'Accept: application/xml', 'Expect:'];
    if (cfg('token')) $headers[] = 'Authorization: Bearer ' . cfg('token');
    $retryAfter = null;
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $xml,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$retryAfter) {
            if (stripos($line, 'Retry-After:') === 0) $retryAfter = (int)trim(substr($line, 12));
            return strlen($line);
        },
    ]);
    $t0 = microtime(true);
    $body = curl_exec($ch);
    $ms = (int)round((microtime(true) - $t0) * 1000);
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($body === false) { $body = curl_error($ch); $http = 0; }
    curl_close($ch);
    return [$http, (string)$body, $ms, $retryAfter];
}

// ─── Lesen ───────────────────────────────────────────────────────────────────

function xFirst(?DOMNode $n, string $name): ?DOMElement {
    if (!$n) return null;
    $l = $n instanceof DOMDocument ? $n->getElementsByTagNameNS('*', $name) : $n->getElementsByTagNameNS('*', $name);
    return $l->length ? $l->item(0) : null;
}
function xText(?DOMNode $n, string $name): string {
    $e = xFirst($n, $name);
    return $e ? trim($e->textContent) : '';
}
// <Name><Text>..</Text></Name>
function xInnerText(?DOMNode $n, string $name): string {
    return xText(xFirst($n, $name), 'Text');
}

// Liest ein Element, das Service und Calls enthält (StopEvent oder TripInfoResult)
function ojpParseServiceBlock(DOMElement $block): ?array {
    $svc = xFirst($block, 'Service');
    if (!$svc) return null;
    $journey = xText($svc, 'JourneyRef');
    $dayRaw = xText($svc, 'OperatingDayRef');
    if ($journey === '' || !preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $dayRaw, $m)) return null;
    $opDay = (int)($m[1] . $m[2] . $m[3]);

    $cat = xFirst($svc, 'ProductCategory');
    $category = $cat ? xInnerText($cat, 'ShortName') : '';
    $operator = xText($svc, 'OperatorRef');

    $calls = [];
    foreach ($block->childNodes as $child) {
        if (!($child instanceof DOMElement)) continue;
        $kind = $child->localName;
        if (!in_array($kind, ['PreviousCall', 'ThisCall', 'OnwardCall'], true)) continue;
        $stopRef = xText($child, 'StopPointRef');
        $station = stationFromRef($stopRef);
        if (!$station) continue;
        $arrEl = xFirst($child, 'ServiceArrival');
        $depEl = xFirst($child, 'ServiceDeparture');
        $calls[] = [
            'kind' => $kind,
            'station' => $station,
            'name' => xInnerText($child, 'StopPointName') ?: xText($child, 'StopPointName'),
            'platform' => xInnerText($child, 'PlannedQuay') ?: xText($child, 'PlannedQuay'),
            'arr' => ojpLocalSeconds($arrEl ? xText($arrEl, 'TimetabledTime') : null, $opDay),
            'dep' => ojpLocalSeconds($depEl ? xText($depEl, 'TimetabledTime') : null, $opDay),
            'no_board' => xText($child, 'NoBoardingAtStop') === 'true' ? 1 : 0,
            'no_alight' => xText($child, 'NoAlightingAtStop') === 'true' ? 1 : 0,
            'cancelled' => xText($child, 'NotServicedStop') === 'true' ? 1 : 0,
        ];
    }
    if (!$calls) return null;

    return [
        'sjyid' => $journey,
        'op_day' => $opDay,
        'number' => xText($svc, 'TrainNumber'),
        'line' => xText($svc, 'PublicCode'),
        'category' => $category,
        'agency_id' => preg_match('/(\d+)$/', $operator, $mm) ? $mm[1] : '',
        'destination' => xInnerText($svc, 'DestinationText'),
        'calls' => $calls,
    ];
}

function ojpLoadXml(string $body): ?DOMDocument {
    $doc = new DOMDocument();
    $prev = libxml_use_internal_errors(true);
    $ok = $doc->loadXML($body, LIBXML_NONET);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    return $ok ? $doc : null;
}

// Alle Fahrten einer StopEvent- oder TripInfo-Antwort
function ojpParseServices(string $body): array {
    $doc = ojpLoadXml($body);
    if (!$doc) return [];
    $out = [];
    foreach ($doc->getElementsByTagNameNS('*', 'StopEvent') as $ev) {
        if ($s = ojpParseServiceBlock($ev)) $out[] = $s;
    }
    foreach ($doc->getElementsByTagNameNS('*', 'TripInfoResult') as $res) {
        if ($s = ojpParseServiceBlock($res)) $out[] = $s;
    }
    return $out;
}

// Fahrt in api_trip und api_trip_stop ablegen (ersetzt frühere Fassung derselben Fahrt)
function saveApiTrip(PDO $pdo, array $t): void {
    $calls = array_values(array_filter($t['calls'], fn($c) => !$c['cancelled']));
    if (!$calls) return;
    $first = $calls[0];
    $last = $calls[count($calls) - 1];
    $pdo->prepare('DELETE FROM api_trip_stop WHERE sjyid = ? AND op_day = ?')->execute([$t['sjyid'], $t['op_day']]);
    $ins = $pdo->prepare('INSERT INTO api_trip_stop (sjyid, op_day, seq, station_id, platform, arr, dep, no_board, no_alight) VALUES (?,?,?,?,?,?,?,?,?)');
    foreach ($calls as $i => $c) {
        $ins->execute([$t['sjyid'], $t['op_day'], $i + 1, $c['station'], $c['platform'], $c['arr'], $c['dep'], $c['no_board'], $c['no_alight']]);
    }
    $pdo->prepare('INSERT OR REPLACE INTO api_trip (sjyid, op_day, short_name, line, category, agency_id, destination, first_station, last_station, first_dep, last_arr, seen)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')->execute([
        $t['sjyid'], $t['op_day'], $t['number'], $t['line'], $t['category'], $t['agency_id'], $t['destination'],
        $first['station'], $last['station'], $first['dep'] ?? $first['arr'], $last['arr'] ?? $last['dep'], time(),
    ]);
}
