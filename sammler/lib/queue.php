<?php
// Job-Queue und Quota-Buchhaltung. Alles in der DB, damit mehrere Läufe sich nicht in die Quere kommen.

require_once __DIR__ . '/ojp.php';
require_once __DIR__ . '/formation.php';

function jobApi(array $job): string { return $job['kind'] === 'formation' ? 'formation' : 'ojp'; }

function enqueue(PDO $pdo, string $kind, string $key, array $params, int $priority = 0): bool {
    $st = $pdo->prepare('INSERT OR IGNORE INTO api_job (kind, jkey, params, priority, created) VALUES (?,?,?,?,?)');
    $st->execute([$kind, $key, json_encode($params, JSON_UNESCAPED_SLASHES), $priority, time()]);
    return $st->rowCount() > 0;
}

// Sekunden, die bis zum nächsten erlaubten Request gewartet werden muss (0 = sofort möglich).
// Gezählt wird rollend, jeder Request zählt, auch fehlgeschlagene.
function quotaWait(PDO $pdo, string $api = 'ojp'): int {
    $now = microtime(true);
    $pre = $api === 'formation' ? 'formation_' : '';
    $perMin = max(1, (int)cfg($pre . 'limit_per_minute'));
    $perDay = max(1, (int)cfg($pre . 'limit_per_day'));
    $q = $pdo->quote($api);
    $wait = 0.0;

    $cool = (int)$pdo->query("SELECT v FROM meta WHERE k = 'cooldown_until_$api'")->fetchColumn();
    if ($cool > $now) $wait = max($wait, $cool - $now);

    $day = $pdo->query('SELECT ts FROM api_call WHERE api = ' . $q . ' AND ts > ' . ($now - 86400) . ' ORDER BY ts')->fetchAll(PDO::FETCH_COLUMN);
    if (count($day) >= $perDay) $wait = max($wait, $day[count($day) - $perDay] + 86400 - $now);

    $min = $pdo->query('SELECT ts FROM api_call WHERE api = ' . $q . ' AND ts > ' . ($now - 60) . ' ORDER BY ts')->fetchAll(PDO::FETCH_COLUMN);
    if (count($min) >= $perMin) $wait = max($wait, $min[count($min) - $perMin] + 60 - $now);

    return $wait > 0 ? (int)ceil($wait) : 0;
}

function quotaUsage(PDO $pdo, string $api = 'ojp'): array {
    $now = microtime(true);
    $q = $pdo->quote($api);
    return [
        'minute' => (int)$pdo->query('SELECT COUNT(*) FROM api_call WHERE api = ' . $q . ' AND ts > ' . ($now - 60))->fetchColumn(),
        'day' => (int)$pdo->query('SELECT COUNT(*) FROM api_call WHERE api = ' . $q . ' AND ts > ' . ($now - 86400))->fetchColumn(),
    ];
}

function nextJob(PDO $pdo): ?array {
    $st = $pdo->prepare("SELECT * FROM api_job WHERE status = 'pending' AND not_before <= ? ORDER BY priority DESC, id LIMIT 1");
    $st->execute([time()]);
    $j = $st->fetch();
    return $j ?: null;
}

// Sendet den Request eines Jobs. Rückgabe: [http, body, ms, retryAfter]
function executeJob(array $job): array {
    if ($job['kind'] === 'formation') {
        $p = json_decode($job['params'], true);
        [$http, $body, $ms, $ra] = formationGet((string)$p['train'], (int)$p['day'], (string)$p['evu']);
        if (formationIsRateLimit($body)) $http = 429;
        return [$http, $body, $ms, $ra];
    }
    return ojpPost(jobRequestXml($job));
}

function jobRequestXml(array $job): string {
    $p = json_decode($job['params'], true);
    if ($job['kind'] === 'stop_events') {
        return ojpStopEventRequest(refFromStation($p['station']), toUtcIso($p['day'], $p['from']), (int)($p['n'] ?? 25));
    }
    if ($job['kind'] === 'trip_info') {
        return ojpTripInfoRequest($p['sjyid'], (int)$p['day']);
    }
    throw new RuntimeException('Unbekannte Job-Art ' . $job['kind']);
}

// Antwort verarbeiten: Fahrten speichern, bei vollen Seiten die nächste Seite einplanen
function processJob(PDO $pdo, array $job, string $body): int {
    if ($job['kind'] === 'formation') return processFormation($pdo, $job, $body) === 'ok' ? 1 : 0;
    $p = json_decode($job['params'], true);
    $services = ojpParseServices($body);
    $pdo->beginTransaction();
    foreach ($services as $s) saveApiTrip($pdo, $s);

    if ($job['kind'] === 'stop_events' && $services) {
        // Die Abfahrten dieser Station, nach Zeit sortiert
        $deps = [];
        foreach ($services as $s) {
            foreach ($s['calls'] as $c) {
                if ($c['kind'] === 'ThisCall' && $c['dep'] !== null) $deps[] = $c['dep'];
            }
        }
        sort($deps);
        $last = $deps ? end($deps) : null;
        $until = (int)($p['until'] ?? 93600);
        $page = (int)($p['page'] ?? 1);
        $n = (int)($p['n'] ?? 25);
        if ($last !== null && count($services) >= $n && $last < $until && $page < (int)($p['max_pages'] ?? 12) && $last + 60 > $p['from']) {
            $p2 = $p;
            $p2['from'] = $last + 60;
            $p2['page'] = $page + 1;
            enqueue($pdo, 'stop_events',
                sprintf('se:%s:%d:%d:%d', $p['station'], $p['day'], $p2['from'], $n), $p2, (int)$job['priority']);
        }
    }
    $pdo->commit();
    return count($services);
}
