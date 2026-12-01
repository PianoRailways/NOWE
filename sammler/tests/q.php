<?php
// Kleiner SQL-Helfer für Tests: php q.php "SELECT ..."
require __DIR__ . '/../lib/core.php';
foreach (db()->query($argv[1]) as $r) echo implode(' | ', $r), PHP_EOL;
