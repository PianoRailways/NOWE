<?php
// Konfiguration des Fahrplan-Sammlers.
// Kopie als config.php anlegen und anpassen. config.php gehört nicht ins Repo.

$tokenFile = __DIR__ . '/token.txt';

return [
    // SQLite-Datei mit allem (Fahrpläne, Queue, Rohdaten, Folgefahrten)
    'db' => __DIR__ . '/data/fahrplan.sqlite',

    // OJP 2.0
    'api_url'       => 'https://api.opentransportdata.swiss/ojp20',
    'token'         => getenv('OJP_TOKEN') ?: (is_file($tokenFile) ? trim(file_get_contents($tokenFile)) : ''),
    'requestor_ref' => 'NOWE26',

    // API-Limits sind 50 pro Minute und 2000 pro Tag. NOWE selbst nutzt denselben Token,
    // darum bleibt hier Luft. Gezählt wird rollend (letzte 60 s, letzte 24 h) und in der DB,
    // das gilt also auch über mehrere Worker-Läufe hinweg.
    'limit_per_minute' => 40,
    'limit_per_day'    => 1500,

    // Formation API (eigener Schlüssel wie in formation-new/proxy.php). Das Limit dieser API ist mir nicht
    // bekannt, die Werte sind vorsichtig geschätzt und getrennt vom OJP-Kontingent gezählt.
    'formation_url'   => 'https://api.opentransportdata.swiss/formation/v2/formations_full',
    'formation_token' => getenv('FORMATION_TOKEN') ?: (is_file(__DIR__ . '/formation_token.txt') ? trim(file_get_contents(__DIR__ . '/formation_token.txt')) : ''),
    'formation_limit_per_minute' => 20,
    'formation_limit_per_day'    => 1000,
    // Betreiber-Zuordnung agency_id -> EVU-Code ("BLSP,33"), Quelle ist die Liste von formation-new
    'evu_map_file' => __DIR__ . '/../formation-new/betreiber.txt',
    // Reihenfolge, falls der Betreiber nicht zugeordnet werden kann
    'evu_fallback' => ['SBBP', 'BLSP', 'SOB', 'THURBO', 'TPF', 'RhB', 'TRN', 'ZB'],

    // Rohantworten der API komprimiert in der DB behalten. Dann lässt sich der Parser
    // später neu laufen (worker.php --reparse), ohne dass die API nochmals gefragt wird.
    'store_raw' => true,

    // Betriebstage, die importiert werden (YYYYMMDD, inklusive)
    'window_from' => 20260901,
    'window_to'   => 20270430,

    // GTFS-Feeds. Jeder Feed liefert nur Tage innerhalb seines Fahrplanjahres.
    'feeds' => [
        // Vergangenes Fahrplanjahr: wird nur geladen, wenn das Fenster (--from/--to) dorthin reicht.
        // URL nach dem Muster der anderen Feeds, bitte auf opentransportdata.swiss prüfen.
        [
            'key' => 'fp2025',
            'url' => 'https://data.opentransportdata.swiss/dataset/timetable-2025-gtfs2020/permalink',
            'valid_from' => 20241215,
            'valid_to'   => 20251213,
        ],
        [
            'key' => 'fp2026',
            'url' => 'https://data.opentransportdata.swiss/dataset/timetable-2026-gtfs2020/permalink',
            'valid_from' => 20251214,
            'valid_to'   => 20261212,
        ],
        [
            'key' => 'fp2027',
            'url' => 'https://data.opentransportdata.swiss/dataset/timetable-2027-gtfs2020/permalink',
            'valid_from' => 20261213,
            'valid_to'   => 20271211,
        ],
    ],

    // Nur Bahn importieren (GTFS route_type 2 und 100 bis 199). Für Bus und Tram: auf false stellen.
    'rail_only' => true,
];
