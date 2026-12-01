<?php
// Arbeitet die API-Queue ab und hält dabei die Limits ein.
//
//   php worker.php                  arbeitet ab, bis die Queue leer ist oder das Budget gerade aufgebraucht ist
//   php worker.php --max=100        höchstens 100 Requests in diesem Lauf
//   php worker.php --loop           bleibt am Laufen und wartet, bis wieder Budget frei ist
//   php worker.php --status         zeigt Queue und Verbrauch
//   php worker.php --reparse        liest gespeicherte Rohantworten neu ein, ohne die API zu fragen
//   php worker.php --retry-failed   setzt fehlgeschlagene Jobs zurück auf offen

require __DIR__ . '/lib/queue.php';

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }
set_time_limit(0);

$o = getopt('', ['max:', 'loop', 'status', 'reparse', 'retry-failed']);
$pdo = db();

function printStatus(PDO $pdo): void {
    $q = $pdo->query('SELECT status, COUNT(*) c FROM api_job GROUP BY status')->fetchAll(PDO::FETCH_KEY_PAIR);
    $u = quotaUsage($pdo);
    out(sprintf('Queue: %d offen, %d erledigt, %d fehlgeschlagen',
        $q['pending'] ?? 0, $q['done'] ?? 0, $q['failed'] ?? 0));
    out(sprintf('Verbrauch: %d/%d in der letzten Minute, %d/%d in den letzten 24 h',
        $u['minute'], cfg('limit_per_minute'), $u['day'], cfg('limit_per_day')));
    $w = quotaWait($pdo);
    if ($w > 0) out("Nächster Request frühestens in $w s");
}

if (isset($o['status'])) { printStatus($pdo); exit(0); }

if (isset($o['retry-failed'])) {
    $n = $pdo->exec("UPDATE api_job SET status = 'pending', tries = 0, not_before = 0, error = NULL WHERE status = 'failed'");
    out("$n Jobs zurückgesetzt.");
    exit(0);
}

if (isset($o['reparse'])) {
    $rows = $pdo->query('SELECT j.*, r.body FROM api_job j JOIN api_result r ON r.job_id = j.id ORDER BY j.id')->fetchAll();
    $n = 0; $trips = 0;
    foreach ($rows as $row) {
        $body = @gzuncompress($row['body']);
        if ($body === false) continue;
        $trips += processJob($pdo, $row, $body);
        $n++;
    }
    out("$n Rohantworten neu gelesen, $trips Fahrten gespeichert.");
    exit(0);
}

if (!cfg('token') && !preg_match('#^http://(127\.0\.0\.1|localhost)#', (string)cfg('api_url'))) {
    fwrite(STDERR, "Kein API-Token. OJP_TOKEN setzen oder sammler/token.txt anlegen.\n");
    exit(1);
}

$max = isset($o['max']) ? (int)$o['max'] : PHP_INT_MAX;
$loop = isset($o['loop']);
$sent = 0;
$stopFlag = false;
if (function_exists('pcntl_signal')) {
    pcntl_async_signals(true);
    pcntl_signal(SIGINT, function () use (&$stopFlag) { $stopFlag = true; });
    pcntl_signal(SIGTERM, function () use (&$stopFlag) { $stopFlag = true; });
}

out('Worker gestartet.');
printStatus($pdo);

while (!$stopFlag && $sent < $max) {
    $job = nextJob($pdo);
    if (!$job) {
        // Jobs mit Wartezeit (Backoff)?
        $later = $pdo->query("SELECT MIN(not_before) FROM api_job WHERE status = 'pending'")->fetchColumn();
        if ($later && $loop) { sleep(max(1, (int)$later - time())); continue; }
        if ($later) {
            $w = (int)$later - time();
            if ($w > 0 && $w <= 120) { out("Warte $w s auf Backoff."); sleep($w); continue; }
        }
        out('Queue leer.');
        break;
    }

    $api = jobApi($job);
    $wait = quotaWait($pdo, $api);
    if ($wait > 0) {
        if ($wait > 120 && !$loop) {
            out(sprintf('Budget aufgebraucht, nächster Request in rund %d min. Abbruch (mit --loop wartet der Worker).', (int)ceil($wait / 60)));
            break;
        }
        if ($wait > 5) out("Limit erreicht, warte $wait s.");
        sleep($wait);
        continue;
    }

    $pdo->prepare('UPDATE api_job SET tries = tries + 1 WHERE id = ?')->execute([$job['id']]);
    [$http, $body, $ms, $retryAfter] = executeJob($job);
    $sent++;
    $pdo->prepare('INSERT INTO api_call (ts, job_id, http, ms, api) VALUES (?,?,?,?,?)')->execute([microtime(true), $job['id'], $http, $ms, $api]);
    $tries = (int)$job['tries'] + 1;

    if ($http === 200 || ($job['kind'] === 'formation' && $http === 404)) {   // 404 = keine Formation zu dieser Nummer
        try {
            $n = processJob($pdo, $job, $body);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            $pdo->prepare("UPDATE api_job SET status = 'failed', error = ? WHERE id = ?")->execute(['Parser: ' . $e->getMessage(), $job['id']]);
            out("Job {$job['id']}: Parserfehler, " . $e->getMessage());
            continue;
        }
        if (cfg('store_raw')) {
            $pdo->prepare('INSERT OR REPLACE INTO api_result (job_id, fetched, body) VALUES (?,?,?)')->execute([$job['id'], time(), gzcompress($body, 6)]);
        }
        $pdo->prepare("UPDATE api_job SET status = 'done', finished = ?, error = NULL WHERE id = ?")->execute([time(), $job['id']]);
        out(sprintf('Job %d %s ok: %d, %d ms', $job['id'], $job['jkey'], $n, $ms));
    } elseif ($http === 429) {
        $pause = max(30, $retryAfter ?? 60);
        $pdo->prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)')->execute(['cooldown_until_' . $api, (string)(time() + $pause)]);
        // 429 ist nicht die Schuld des Jobs: den Versuch nicht zählen
        $pdo->prepare("UPDATE api_job SET tries = tries - 1, error = 'HTTP 429' WHERE id = ?")->execute([$job['id']]);
        out("HTTP 429 von der API. Pause $pause s. Das Limit ist tiefer als konfiguriert oder NOWE verbraucht mit.");
    } elseif ($http === 401 || $http === 403) {
        // Liegt am Token, nicht am Job: offen lassen und abbrechen
        $pdo->prepare("UPDATE api_job SET tries = tries - 1, error = ? WHERE id = ?")->execute(['HTTP ' . $http, $job['id']]);
        out("HTTP $http: Token abgelehnt, Abbruch.");
        break;
    } else {
        $err = 'HTTP ' . $http . ': ' . substr(preg_replace('/\s+/', ' ', $body), 0, 200);
        if ($http >= 400 && $http < 500 && $http !== 408) {
            $pdo->prepare("UPDATE api_job SET status = 'failed', error = ? WHERE id = ?")->execute([$err, $job['id']]);
        } elseif ($tries >= 5) {
            $pdo->prepare("UPDATE api_job SET status = 'failed', error = ? WHERE id = ?")->execute([$err, $job['id']]);
        } else {
            $pdo->prepare("UPDATE api_job SET not_before = ?, error = ? WHERE id = ?")->execute([time() + 30 * (2 ** $tries), $err, $job['id']]);
        }
        out("Job {$job['id']}: $err");
    }
}

out("Fertig, $sent Requests gesendet.");
printStatus($pdo);
