<?php
// Folgefahrten finden: welcher Zug wird an einem Endbahnhof zu welchem?
//
//   php successors.php --date=2026-12-15
//   php successors.php --date=2026-12-15 --all-stations --min-score=50 --max-turn=3600 --list
//
// 1. Formation API (Methode "formation"): jedes Fahrzeug nennt seine vorherige und nächste Fahrt. Das ist der echte Umlauf.
//    Nummern, die weder im Fahrplan noch in der API noch unter den MIKU-Nachträgen stehen (Dienstzüge, Leermaterial),
//    landen in miku_todo, damit sie in MIKU nachgeschaut werden können (php miku_todo.php).
// 2. Wo keine Formation-Daten vorliegen (Methode "heuristic"): OJP kennt kein Folgezug-Feld, darum wird er aus
//    Ankunft und Abfahrt am selben Bahnhof abgeleitet und bewertet:
//   Wendezeit, gleiches Gleis, gleicher Betreiber, Rückfahrt über denselben Vorgängerhalt, gleiche Linie.
// Jede Ankunft bekommt höchstens eine Abfahrt und umgekehrt (gierige Zuordnung nach Punktzahl).
// "api_seen" heisst: die API zeigt die Folgefahrt am selben Tag mit Start in genau diesem Bahnhof.

require __DIR__ . '/lib/trips.php';

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }

$o = getopt('', ['date:', 'min-turn:', 'max-turn:', 'min-score:', 'all-stations', 'list']);
if (empty($o['date'])) { fwrite(STDERR, "--date=YYYY-MM-DD fehlt.\n"); exit(2); }
$day = parseDateArg($o['date']);
$minTurn = (int)($o['min-turn'] ?? 120);
$maxTurn = (int)($o['max-turn'] ?? 5400);
$minScore = (int)($o['min-score'] ?? 40);

$pdo = db();
$trips = loadDayTrips($pdo, $day);
if (!$trips) { fwrite(STDERR, "Keine Fahrten für $day. GTFS importiert?\n"); exit(1); }

$region = $pdo->query('SELECT station_id FROM station WHERE in_region = 1')->fetchAll(PDO::FETCH_COLUMN);
$region = array_flip($region);
$names = $pdo->query('SELECT station_id, name FROM station')->fetchAll(PDO::FETCH_KEY_PAIR);

$ends = []; $starts = [];
foreach ($trips as $t) {
    if (!isset($o['all-stations']) && $region && !isset($region[$t['last_station']]) && !isset($region[$t['first_station']])) continue;
    $ends[$t['last_station']][] = $t;
    $starts[$t['first_station']][] = $t;
}

function pairScore(array $t, array $u, int $gap): array {
    $why = [];
    $s = $gap <= 600 ? 40 : ($gap <= 1200 ? 34 : ($gap <= 1800 ? 26 : ($gap <= 3600 ? 12 : 4)));
    $why[] = 'Wende ' . round($gap / 60) . ' min';
    $same = 0;
    if ($t['last_platform'] !== '' && $u['first_platform'] !== '') {
        if ($t['last_platform'] === $u['first_platform']) { $s += 22; $same = 1; $why[] = 'gleiches Gleis ' . $t['last_platform']; }
        else $why[] = 'Gleis ' . $t['last_platform'] . ' zu ' . $u['first_platform'];
    } else {
        $s += 5;
    }
    if ($t['agency_id'] !== '' && $t['agency_id'] === $u['agency_id']) { $s += 14; $why[] = 'gleicher Betreiber'; }
    if ($t['penult'] && $t['penult'] === $u['second']) { $s += 14; $why[] = 'Rückfahrt'; }
    if ($t['line'] !== '' && $t['line'] === $u['line']) { $s += 10; $why[] = 'gleiche Linie ' . $t['line']; }
    return [$s, $same, implode(', ', $why)];
}

$result = [];
$usedT = []; $usedU = [];   // über alle Stationen: wer schon eine Zuordnung aus der Formation hat

// ─── 1. Formation ────────────────────────────────────────────────────────────
$byNumber = []; $bySjy = [];
foreach ($trips as $t) {
    $byNumber[$t['number']][] = $t;
    if ($t['sjyid'] !== '') $bySjy[$t['sjyid']] = $t;
}
$resolve = function (string $num, string $sjy) use ($byNumber, $bySjy) {
    if ($sjy !== '' && isset($bySjy[$sjy])) return $bySjy[$sjy];
    $c = $byNumber[$num] ?? [];
    return count($c) === 1 ? $c[0] : (count($c) > 1 ? $c[0] : null);
};
$links = [];
foreach ($pdo->query('SELECT * FROM formation_link WHERE op_day = ' . $day) as $r) $links[$r['train_number']][] = $r;

$todo = [];   // Nummer => ['n' => Kontext Fahrt davor, 'v' => Kontext Fahrt danach]
$addTodo = function (string $num, array $t, string $dir) use (&$todo, $region) {
    $st = $dir === 'N' ? $t['last_station'] : $t['first_station'];
    if ($region && !isset($region[$st]) && !isset($GLOBALS['o']['all-stations'])) return;
    // 'N': der Dienstzug folgt auf $t. 'V': der Dienstzug läuft vor $t.
    $todo[$num][$dir === 'N' ? 'before' : 'after'] = $t;
    $todo[$num]['dir'] = ($todo[$num]['dir'] ?? '') . $dir;
};
$nFormation = 0;
foreach ($trips as $t) {
    foreach ($links[$t['number']] ?? [] as $l) {
        $rel = $resolve($l['rel_number'], $l['rel_sjyid']);
        if ($l['direction'] === 'N') {
            if (!$rel) { $addTodo($l['rel_number'], $t, 'N'); continue; }
            [$from, $to] = [$t, $rel];
        } else {
            if (!$rel) { $addTodo($l['rel_number'], $t, 'V'); continue; }
            [$from, $to] = [$rel, $t];
        }
        if ($from['key'] === $to['key'] || isset($usedT[$from['key']]) || isset($usedU[$to['key']])) continue;
        $gap = $to['first_dep'] - $from['last_arr'];
        $sameStation = $from['last_station'] === $to['first_station'];
        $vehicles = json_decode($l['vehicles'] ?? '[]', true) ?: [];
        $why = 'Fahrzeug-Umlauf (Formation)' . ($vehicles ? ', ' . implode(' ', array_slice($vehicles, 0, 3)) : '')
             . ($sameStation ? '' : ', Fahrzeug fährt dazwischen leer (' . $from['last_station'] . ' nach ' . $to['first_station'] . ')');
        $usedT[$from['key']] = $usedU[$to['key']] = true;
        $result[] = [
            't' => $from['key'], 'u' => $to['key'], 'score' => $sameStation ? 100 : 90, 'gap' => $gap,
            'same' => (int)($from['last_platform'] !== '' && $from['last_platform'] === $to['first_platform']),
            'why' => $why, 'ambiguous' => 0, 'station' => $from['last_station'], 'method' => 'formation',
            'api_seen' => (int)($to['api_seen'] && $to['api_first'] === $to['first_station']),
        ];
        $nFormation++;
    }
}

// Wer laut Formation ein anderes Folgefahrzeug-Ziel hat (auch unaufgelöst, z.B. Dienstzug), bleibt der Heuristik fern
foreach ($trips as $t) {
    foreach ($links[$t['number']] ?? [] as $l) {
        if ($l['direction'] === 'N') $usedT[$t['key']] = true; else $usedU[$t['key']] = true;
    }
}

// ─── 2. Heuristik für den Rest ───────────────────────────────────────────────
foreach ($ends as $station => $arrivals) {
    $station = (string)$station;   // PHP macht aus numerischen Schlüsseln ints
    $cand = [];
    foreach ($arrivals as $t) {
        if (isset($usedT[$t['key']])) continue;
        foreach ($starts[$station] ?? [] as $u) {
            if ($u['key'] === $t['key'] || isset($usedU[$u['key']])) continue;
            $gap = $u['first_dep'] - $t['last_arr'];
            if ($gap < $minTurn || $gap > $maxTurn) continue;
            [$score, $same, $why] = pairScore($t, $u, $gap);
            if ($score < $minScore) continue;
            $cand[] = ['t' => $t['key'], 'u' => $u['key'], 'score' => $score, 'gap' => $gap, 'same' => $same, 'why' => $why];
        }
    }
    usort($cand, fn($a, $b) => [$b['score'], $a['gap']] <=> [$a['score'], $b['gap']]);

    $chosen = [];
    foreach ($cand as $c) {
        if (isset($usedT[$c['t']]) || isset($usedU[$c['u']])) continue;
        $usedT[$c['t']] = $usedU[$c['u']] = true;
        $chosen[] = $c;
    }
    foreach ($chosen as $c) {
        $other = 0;
        foreach ($cand as $d) {
            if ($d === $c) continue;
            if ($d['t'] === $c['t'] || $d['u'] === $c['u']) $other = max($other, $d['score']);
        }
        $u = $trips[$c['u']];
        $c['ambiguous'] = $other >= $c['score'] - 10 ? 1 : 0;
        $c['api_seen'] = ($u['api_seen'] && $u['api_first'] === $station) ? 1 : 0;
        $c['station'] = $station;
        $c['method'] = 'heuristic';
        $result[] = $c;
    }
}

$pdo->beginTransaction();
$pdo->prepare('DELETE FROM succession WHERE op_day = ?')->execute([$day]);
$ins = $pdo->prepare('INSERT OR REPLACE INTO succession (op_day, from_key, to_key, station_id, gap, score, same_platform, api_seen, ambiguous, why, method) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
foreach ($result as $c) {
    $ins->execute([$day, $c['t'], $c['u'], $c['station'], $c['gap'], $c['score'], $c['same'], $c['api_seen'], $c['ambiguous'], $c['why'], $c['method']]);
}
$pdo->commit();

$keep = $pdo->prepare('INSERT OR REPLACE INTO miku_todo (op_day, train_number, context_key, context_number, direction, station_id, window_from, window_to, status)
    VALUES (?,?,?,?,?,?,?,?, COALESCE((SELECT status FROM miku_todo WHERE op_day = ? AND train_number = ?), "offen"))');
$pdo->beginTransaction();
$pdo->prepare("DELETE FROM miku_todo WHERE op_day = ? AND status = 'offen'")->execute([$day]);
foreach ($todo as $num => $x) {
    $b = $x['before'] ?? null; $a = $x['after'] ?? null;
    if ($b && $a)   { $st = $b['last_station'];  $from = $b['last_arr']; $to = $a['first_dep']; }
    elseif ($b)     { $st = $b['last_station'];  $from = $b['last_arr']; $to = $b['last_arr'] + 10800; }
    else            { $st = $a['first_station']; $from = max(0, $a['first_dep'] - 10800); $to = $a['first_dep']; }
    $ctx = $b ?? $a;
    $ctxNum = ($b && $a) ? $b['number'] . ' und ' . $a['number'] : $ctx['number'];
    $keep->execute([$day, (string)$num, $ctx['key'], $ctxNum, $x['dir'], $st, $from, $to, $day, (string)$num]);
}
$pdo->commit();
out(sprintf('%d Zuordnungen aus der Formation, %d Nummern für MIKU vorgemerkt (php miku_todo.php --date=%s).', $nFormation, count($todo), $o['date']));

$nEnd = 0;
foreach ($ends as $arr) $nEnd += count($arr);
$amb = count(array_filter($result, fn($c) => $c['ambiguous']));
$noForm = 0;
$api = count(array_filter($result, fn($c) => $c['api_seen']));
out(sprintf('%d Folgefahrten zugeordnet (%d unsicher, %d von der API bestätigt). Fahrten mit Ende in der Region: %d.',
    count($result), $amb, $api, $nEnd - 0));

// Fahrten ohne Folgefahrt, die in der Region enden: Abstellung oder Lücke in den Daten
$have = array_column($result, 't');
$no = 0;
foreach ($trips as $t) {
    if (isset($region[$t['last_station']]) && !in_array($t['key'], $have, true) && isset($ends[$t['last_station']])) $no++;
}
out("$no Fahrten enden in der Region ohne erkannte Folgefahrt (Abstellung oder Lücke).");

if (isset($o['list'])) {
    usort($result, fn($a, $b) => [$a['station'], $trips[$a['t']]['last_arr']] <=> [$b['station'], $trips[$b['t']]['last_arr']]);
    foreach ($result as $c) {
        $t = $trips[$c['t']]; $u = $trips[$c['u']];
        printf("%-14s %s %-8s an %s  ->  %-8s ab %s  %3d%s%s %-9s (%s)\n",
            $names[$c['station']] ?? $c['station'],
            $t['category'] ?: '', $t['number'], substr(fmtTime($t['last_arr']), 0, 5),
            $u['number'], substr(fmtTime($u['first_dep']), 0, 5),
            $c['score'], $c['ambiguous'] ? ' ?' : '', $c['api_seen'] ? ' API' : '', $c['method'], $c['why']);
    }
}
