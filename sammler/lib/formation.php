<?php
// Formation API: Request, Antwort lesen, Umlauf-Verbindungen speichern

require_once __DIR__ . '/core.php';

// agency_id -> EVU-Code. Datei mit Zeilen "BLSP,33" (Code, agency_id), wie formation-new/betreiber.txt
function evuForAgency(?string $agencyId): ?string {
    static $map = null;
    if ($map === null) {
        $map = [];
        $f = cfg('evu_map_file');
        if ($f && is_file($f)) {
            foreach (file($f, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
                $p = explode(',', $line);
                if (count($p) >= 2 && !isset($map[trim($p[1])])) $map[trim($p[1])] = trim($p[0]);
            }
        }
    }
    return $map[(string)$agencyId] ?? null;
}

function formationCandidates(?string $agencyId): array {
    $first = evuForAgency($agencyId);
    $list = $first ? [$first] : [];
    foreach (cfg('evu_fallback') as $e) if ($e !== $first) $list[] = $e;
    return $list;
}

function opDayIso(int $d): string {
    return sprintf('%04d-%02d-%02d', intdiv($d, 10000), intdiv($d % 10000, 100), $d % 100);
}

// GET, Rückgabe [http, body, ms, retryAfter]
function formationGet(string $train, int $day, string $evu): array {
    $url = cfg('formation_url') . '?trainNumber=' . urlencode($train) . '&operationDate=' . urlencode(opDayIso($day)) . '&evu=' . urlencode($evu);
    $ch = curl_init($url);
    $retryAfter = null;
    $h = ['Accept: application/json'];
    if (cfg('formation_token')) $h[] = 'Authorization: Bearer ' . cfg('formation_token');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30, CURLOPT_HTTPHEADER => $h,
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

function formationJson(string $body): ?array {
    $i = strpos($body, '{');
    if ($i === false) return null;
    $d = json_decode(substr($body, $i), true);
    return is_array($d) ? $d : null;
}

function formationIsRateLimit(string $body): bool {
    $d = formationJson($body);
    $msg = is_array($d) ? (is_string($d['error'] ?? null) ? $d['error'] : ($d['error']['message'] ?? '')) : '';
    return stripos((string)$msg, 'Rate Limit') !== false;
}

// Verarbeitet eine Antwort. Rückgabe: 'ok', 'no_data'
function processFormation(PDO $pdo, array $job, string $body): string {
    $p = json_decode($job['params'], true);
    $d = formationJson($body);
    $train = (string)$p['train'];
    $day = (int)$p['day'];
    $evu = (string)$p['evu'];

    if (!$d || empty($d['formations'])) {
        // Nächster Betreiber, falls noch einer übrig ist
        $rest = $p['evus'] ?? [];
        if ($rest) {
            $next = array_shift($rest);
            $p2 = ['train' => $train, 'day' => $day, 'evu' => $next, 'evus' => $rest];
            enqueue($pdo, 'formation', "fo:$train:$day:$next", $p2, (int)$job['priority']);
        } else {
            $pdo->prepare('INSERT OR REPLACE INTO formation_info VALUES (?,?,?,?,?,?)')->execute([$day, $train, null, null, 'no_data', time()]);
        }
        return 'no_data';
    }

    $meta = $d['journeyMetaInformation'] ?? [];
    $sjy = (string)($meta['sjyid'] ?? $meta['SJYID'] ?? $meta['swissJourneyId'] ?? '');
    $links = [];
    foreach ($d['formations'] as $formation) {
        foreach ($formation['formationVehicles'] ?? [] as $veh) {
            $vp = $veh['vehicleProperties'] ?? [];
            // Fahrzeugkennung: Feldnamen noch nicht an echten Antworten geprüft, darum mehrere Kandidaten
            $vref = (string)($vp['vehicleNumber'] ?? $vp['uicNumber'] ?? $vp['evn'] ?? $veh['vehicleNumber'] ?? $veh['evn'] ?? '');
            foreach (['V' => 'previousVehicleJourney', 'N' => 'nextVehicleJourney'] as $dir => $field) {
                $info = $vp['vehicleRelation'][$field] ?? null;
                if (!$info) continue;
                $jm = $info['journeyMetaInformation'] ?? [];
                $tm = $info['trainMetaInformation'] ?? [];
                $num = (string)($tm['trainNumber'] ?? '');
                $rs = (string)($jm['SJYID'] ?? $jm['sjyid'] ?? '');
                if ($num === '' || (int)$num <= 0 || ($rs !== '' && $rs === $sjy)) continue;
                $rd = preg_match('/^(\d{4})-?(\d{2})-?(\d{2})/', (string)($jm['operationDate'] ?? ''), $m) ? (int)($m[1] . $m[2] . $m[3]) : $day;
                $k = "$dir|$num|$rs|$rd";
                $links[$k] ??= ['dir' => $dir, 'num' => $num, 'sjy' => $rs, 'day' => $rd, 'to' => (string)($tm['toCode'] ?? ''), 'veh' => []];
                if ($vref !== '') $links[$k]['veh'][$vref] = true;
            }
        }
    }
    $pdo->beginTransaction();
    $pdo->prepare('DELETE FROM formation_link WHERE op_day = ? AND train_number = ?')->execute([$day, $train]);
    $ins = $pdo->prepare('INSERT OR REPLACE INTO formation_link VALUES (?,?,?,?,?,?,?,?,?,?)');
    foreach ($links as $l) {
        $ins->execute([$day, $train, $evu, $sjy, $l['dir'], $l['num'], $l['sjy'], $l['day'], $l['to'], json_encode(array_keys($l['veh']))]);
    }
    $pdo->prepare('INSERT OR REPLACE INTO formation_info VALUES (?,?,?,?,?,?)')->execute([$day, $train, $evu, $sjy, 'ok', time()]);
    $pdo->commit();
    return 'ok';
}
