<?php
// Nummern, die der Sammler nicht auflösen konnte (Dienstzüge, Leermaterial), zum Nachschauen in MIKU.
//
//   php miku_todo.php                         zeigt die offenen Nummern
//   php miku_todo.php --date=2026-12-15 --out=miku.csv     schreibt eine CSV zum Ausfüllen
//   php miku_todo.php --import=miku.csv       liest die ausgefüllte CSV ein
//
// CSV (Trennzeichen ;): In MIKU nachschauen und die Spalten start_station, end_station, start_time, end_time
// ausfüllen. Stationen als 7-stellige Nummer oder genauer Name, Zeiten als HH:MM. Gleise sind optional.
// Beim Import werden die Züge als Fahrten der Quelle "miku" geführt. Danach `successors.php` neu laufen lassen,
// dann sind die Lücken in der Kette geschlossen.

require __DIR__ . '/lib/core.php';
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Nur Konsole.'); }

$o = getopt('', ['date:', 'out:', 'import:', 'all']);
$pdo = db();
$cols = ['op_day', 'train_number', 'direction', 'context_number', 'station', 'station_name', 'window_from', 'window_to',
         'start_station', 'end_station', 'start_time', 'end_time', 'start_platform', 'end_platform', 'note'];

if (!empty($o['import'])) {
    $fp = fopen($o['import'], 'r');
    $head = fgetcsv($fp, 0, ';', '"', '');
    $head[0] = preg_replace('/^\xEF\xBB\xBF/', '', $head[0]);
    $idx = array_flip($head);
    $byName = [];
    foreach ($pdo->query('SELECT station_id, name FROM station') as $r) $byName[mb_strtolower($r['name'])] = $r['station_id'];
    $stn = function (string $v) use ($byName) { $v = trim($v); return stationFromRef($v) ?? ($byName[mb_strtolower($v)] ?? null); };
    $time = function (string $v) { $v = trim($v); if (preg_match('/^(\d{1,2}):(\d{2})$/', $v, $m)) return $m[1] * 3600 + $m[2] * 60; return gtfsTime($v); };
    $ins = $pdo->prepare('INSERT OR REPLACE INTO manual_trip (op_day, train_number, start_station, end_station, start_time, end_time, start_platform, end_platform, note) VALUES (?,?,?,?,?,?,?,?,?)');
    $done = $pdo->prepare("UPDATE miku_todo SET status = 'erledigt' WHERE op_day = ? AND train_number = ?");
    $n = 0; $skip = 0;
    while (($r = fgetcsv($fp, 0, ';', '"', '')) !== false) {
        $g = fn($k) => isset($idx[$k], $r[$idx[$k]]) ? trim($r[$idx[$k]]) : '';
        if ($g('start_station') === '' && $g('end_station') === '') continue;
        $a = $stn($g('start_station')); $b = $stn($g('end_station'));
        $ta = $time($g('start_time')); $tb = $time($g('end_time'));
        if (!$a || !$b || $ta === null || $tb === null) { out('Zeile übersprungen, Angaben unlesbar: Zug ' . $g('train_number')); $skip++; continue; }
        if ($tb < $ta) $tb += 86400;
        $ins->execute([(int)$g('op_day'), $g('train_number'), $a, $b, $ta, $tb, $g('start_platform'), $g('end_platform'), $g('note')]);
        $done->execute([(int)$g('op_day'), $g('train_number')]);
        $n++;
    }
    fclose($fp);
    out("$n Dienstzüge importiert, $skip übersprungen.");
    exit(0);
}

$where = "status = 'offen'";
$args = [];
if (!empty($o['date'])) { $where .= ' AND op_day = ?'; $args[] = parseDateArg($o['date']); }
$q = $pdo->prepare("SELECT t.*, s.name AS station_name FROM miku_todo t LEFT JOIN station s ON s.station_id = t.station_id WHERE $where ORDER BY op_day, window_from, train_number");
$q->execute($args);
$rows = $q->fetchAll();
if (!$rows) { out('Keine offenen Nummern.'); exit(0); }

foreach ($rows as $r) {
    printf("%d  Zug %-7s %s Zug %-11s bei %-16s %s bis %s\n", $r['op_day'], $r['train_number'],
        $r['direction'] === 'N' ? 'nach' : ($r['direction'] === 'V' ? 'vor ' : 'zwischen'), $r['context_number'], $r['station_name'] ?: $r['station_id'],
        substr(fmtTime($r['window_from']), 0, 5), substr(fmtTime($r['window_to']), 0, 5));
}
out(count($rows) . ' offene Nummern.');

if (!empty($o['out'])) {
    $fp = fopen($o['out'], 'w');
    fwrite($fp, "\xEF\xBB\xBF");
    fputcsv($fp, $cols, ';', '"', '');
    foreach ($rows as $r) {
        fputcsv($fp, [$r['op_day'], $r['train_number'], $r['direction'], $r['context_number'], $r['station_id'], $r['station_name'],
            substr(fmtTime($r['window_from']), 0, 5), substr(fmtTime($r['window_to']), 0, 5), '', '', '', '', '', '', ''], ';', '"', '');
    }
    fclose($fp);
    out('CSV geschrieben: ' . $o['out']);
}
