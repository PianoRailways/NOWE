<?php
// Gemeinsame Helfer: Konfiguration, Datenbank, Zeit- und ID-Umrechnung

date_default_timezone_set('Europe/Zurich');

function cfg(?string $key = null) {
    static $c = null;
    if ($c === null) {
        $file = __DIR__ . '/../config.php';
        $c = require (is_file($file) ? $file : __DIR__ . '/../config.example.php');
        if (($env = getenv('SAMMLER_DB')) !== false && $env !== '') $c['db'] = $env;
        if (($env = getenv('SAMMLER_API_URL')) !== false && $env !== '') $c['api_url'] = $env;
        if (($env = getenv('SAMMLER_LIMIT_MIN')) !== false && $env !== '') $c['limit_per_minute'] = (int)$env;
        if (($env = getenv('SAMMLER_FORMATION_URL')) !== false && $env !== '') $c['formation_url'] = $env;
        if (($env = getenv('SAMMLER_LIMIT_DAY')) !== false && $env !== '') $c['limit_per_day'] = (int)$env;
    }
    return $key === null ? $c : ($c[$key] ?? null);
}

function db(): PDO {
    static $pdo = null;
    if ($pdo) return $pdo;
    $path = cfg('db');
    if (!is_dir(dirname($path))) mkdir(dirname($path), 0775, true);
    $pdo = new PDO('sqlite:' . $path);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec('PRAGMA journal_mode = WAL');
    $pdo->exec('PRAGMA busy_timeout = 15000');
    migrate($pdo);
    return $pdo;
}

function migrate(PDO $pdo): void {
    $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;

-- Stammdaten
CREATE TABLE IF NOT EXISTS station (
    station_id TEXT PRIMARY KEY,          -- 7-stellige UIC/DiDok-Nummer, z.B. 8503000
    name TEXT, lat REAL, lon REAL,
    sloid TEXT,                           -- nur setzen, wenn die abgeleitete SLOID nicht stimmt
    in_region INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS agency (agency_id TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS service (
    service_id INTEGER PRIMARY KEY AUTOINCREMENT,
    feed TEXT NOT NULL, name TEXT NOT NULL, UNIQUE (feed, name)
);
CREATE TABLE IF NOT EXISTS service_date (
    service_id INTEGER NOT NULL, date INTEGER NOT NULL, PRIMARY KEY (service_id, date)
) WITHOUT ROWID;

-- Fahrplan aus GTFS
CREATE TABLE IF NOT EXISTS trip (
    trip_id TEXT PRIMARY KEY, feed TEXT, service_id INTEGER NOT NULL,
    short_name TEXT, line TEXT, route_type INTEGER, agency_id TEXT, headsign TEXT, sjyid TEXT,
    first_station TEXT, last_station TEXT, first_dep INTEGER, last_arr INTEGER, n_stops INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trip_sjyid ON trip (sjyid);
CREATE INDEX IF NOT EXISTS trip_short ON trip (short_name);
CREATE INDEX IF NOT EXISTS trip_first ON trip (first_station);
CREATE INDEX IF NOT EXISTS trip_last ON trip (last_station);
CREATE TABLE IF NOT EXISTS trip_stop (
    trip_id TEXT NOT NULL, seq INTEGER NOT NULL, station_id TEXT NOT NULL, stop_id TEXT, platform TEXT,
    arr INTEGER, dep INTEGER,             -- Sekunden ab Mitternacht des Betriebstags, kann über 86400 liegen
    pickup INTEGER DEFAULT 0, dropoff INTEGER DEFAULT 0,
    PRIMARY KEY (trip_id, seq)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trip_stop_station ON trip_stop (station_id);

-- Queue und Rohdaten der API
CREATE TABLE IF NOT EXISTS api_job (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, jkey TEXT NOT NULL UNIQUE, params TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
    tries INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL DEFAULT 0,
    created INTEGER, finished INTEGER, error TEXT
);
CREATE INDEX IF NOT EXISTS api_job_pick ON api_job (status, not_before, priority);
CREATE TABLE IF NOT EXISTS api_call (   -- jeder Request zählt, auch Fehler
    id INTEGER PRIMARY KEY, ts REAL NOT NULL, job_id INTEGER, http INTEGER, ms INTEGER, api TEXT NOT NULL DEFAULT 'ojp'
);
CREATE INDEX IF NOT EXISTS api_call_ts ON api_call (ts);
CREATE TABLE IF NOT EXISTS api_result (job_id INTEGER PRIMARY KEY, fetched INTEGER, body BLOB);

-- Fahrten, wie die API sie liefert (StopEvent und TripInfo)
CREATE TABLE IF NOT EXISTS api_trip (
    sjyid TEXT NOT NULL, op_day INTEGER NOT NULL,
    short_name TEXT, line TEXT, category TEXT, agency_id TEXT, destination TEXT,
    first_station TEXT, last_station TEXT, first_dep INTEGER, last_arr INTEGER, seen INTEGER,
    PRIMARY KEY (sjyid, op_day)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS api_trip_stop (
    sjyid TEXT NOT NULL, op_day INTEGER NOT NULL, seq INTEGER NOT NULL,
    station_id TEXT, platform TEXT, arr INTEGER, dep INTEGER, no_board INTEGER DEFAULT 0, no_alight INTEGER DEFAULT 0,
    PRIMARY KEY (sjyid, op_day, seq)
) WITHOUT ROWID;

-- Formation API: Fahrzeuge und ihr Umlauf (vorherige und nächste Fahrt je Fahrzeug)
CREATE TABLE IF NOT EXISTS formation_link (
    op_day INTEGER NOT NULL, train_number TEXT NOT NULL, evu TEXT, sjyid TEXT,
    direction TEXT NOT NULL,              -- 'V' = vorher, 'N' = nachher
    rel_number TEXT NOT NULL, rel_sjyid TEXT NOT NULL DEFAULT '', rel_day INTEGER, rel_to_code TEXT,
    vehicles TEXT,                        -- Fahrzeugkennungen, die diese Verbindung tragen (JSON-Liste)
    PRIMARY KEY (op_day, train_number, direction, rel_number, rel_sjyid)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS formation_info (
    op_day INTEGER NOT NULL, train_number TEXT NOT NULL, evu TEXT, sjyid TEXT, status TEXT, fetched INTEGER,
    PRIMARY KEY (op_day, train_number)
) WITHOUT ROWID;
-- Nummern, die nicht aufgelöst werden konnten (meist Dienstzüge): hier in MIKU nachschauen
CREATE TABLE IF NOT EXISTS miku_todo (
    op_day INTEGER NOT NULL, train_number TEXT NOT NULL,
    context_key TEXT,                     -- Fahrt, an der die Nummer aufgefallen ist
    context_number TEXT, direction TEXT,  -- 'V' = läuft vor dieser Fahrt, 'N' = danach
    station_id TEXT, window_from INTEGER, window_to INTEGER,
    status TEXT NOT NULL DEFAULT 'offen',
    PRIMARY KEY (op_day, train_number)
) WITHOUT ROWID;
-- Von Hand nachgetragene Fahrten (Dienstzüge aus MIKU)
CREATE TABLE IF NOT EXISTS manual_trip (
    op_day INTEGER NOT NULL, train_number TEXT NOT NULL,
    start_station TEXT NOT NULL, end_station TEXT NOT NULL, start_time INTEGER, end_time INTEGER,
    start_platform TEXT, end_platform TEXT, note TEXT,
    PRIMARY KEY (op_day, train_number)
) WITHOUT ROWID;

-- Abgeleitet
CREATE TABLE IF NOT EXISTS succession (
    op_day INTEGER NOT NULL, from_key TEXT NOT NULL, to_key TEXT NOT NULL, station_id TEXT NOT NULL,
    gap INTEGER, score INTEGER, same_platform INTEGER, api_seen INTEGER, ambiguous INTEGER, why TEXT, method TEXT,
    PRIMARY KEY (op_day, from_key)
) WITHOUT ROWID;
-- Durchfahrten, die nicht im Kundenfahrplan stehen (später aus grafapla)
CREATE TABLE IF NOT EXISTS trip_pass (
    trip_key TEXT NOT NULL, after_seq INTEGER NOT NULL, station_id TEXT NOT NULL, t INTEGER, source TEXT,
    PRIMARY KEY (trip_key, after_seq, station_id)
) WITHOUT ROWID;
SQL);
}

// ─── Zeit ────────────────────────────────────────────────────────────────────

// GTFS "HH:MM:SS" (auch 25:10:00) -> Sekunden
function gtfsTime(?string $s): ?int {
    $s = trim((string)$s);
    if ($s === '' || !preg_match('/^(\d+):(\d{2}):(\d{2})$/', $s, $m)) return null;
    return (int)$m[1] * 3600 + (int)$m[2] * 60 + (int)$m[3];
}

function fmtTime(?int $sec): ?string {
    if ($sec === null) return null;
    return sprintf('%02d:%02d:%02d', intdiv($sec, 3600), intdiv($sec % 3600, 60), $sec % 60);
}

function parseDateArg(string $s): int {
    $d = preg_replace('/\D/', '', $s);
    if (strlen($d) !== 8) { fwrite(STDERR, "Datum '$s' nicht lesbar, erwartet YYYY-MM-DD.\n"); exit(2); }
    return (int)$d;
}

// Wanduhrzeit der API (UTC mit Z, mit Offset oder ohne Zone) -> Sekunden ab Mitternacht des Betriebstags
function ojpLocalSeconds(?string $iso, int $opDay): ?int {
    $iso = trim((string)$iso);
    if ($iso === '') return null;
    try { $dt = new DateTimeImmutable($iso); } catch (Exception $e) { return null; }
    $dt = $dt->setTimezone(new DateTimeZone('Europe/Zurich'));
    $days = (int)round((strtotime($dt->format('Y-m-d') . ' UTC') - strtotime(sprintf('%08d', $opDay) . ' UTC')) / 86400);
    return $days * 86400 + (int)$dt->format('H') * 3600 + (int)$dt->format('i') * 60 + (int)$dt->format('s');
}

// Betriebstag + Sekunden -> UTC-ISO für DepArrTime
function toUtcIso(int $opDay, int $sec): string {
    $base = DateTimeImmutable::createFromFormat('!Ymd', sprintf('%08d', $opDay), new DateTimeZone('Europe/Zurich'));
    $local = $base->modify(sprintf('+%d days', intdiv($sec, 86400)))
                  ->setTime(intdiv($sec % 86400, 3600), intdiv($sec % 3600, 60), $sec % 60);
    return $local->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
}

// ─── IDs ─────────────────────────────────────────────────────────────────────

// SLOID, UIC-Nummer oder GTFS-Stop-ID -> 7-stellige Stationsnummer
function stationFromRef(?string $ref): ?string {
    $ref = trim((string)$ref);
    if (preg_match('/^ch:1:sloid:(\d+)/', $ref, $m)) return '85' . str_pad($m[1], 5, '0', STR_PAD_LEFT);
    if (preg_match('/^(?:Parent)?(\d{7})(?!\d)/', $ref, $m)) return $m[1];
    return null;
}

// Stationsnummer -> StopPlaceRef für die API
function refFromStation(string $station): string {
    static $overrides = null;
    if ($overrides === null) {
        $overrides = [];
        foreach (db()->query('SELECT station_id, sloid FROM station WHERE sloid IS NOT NULL AND sloid <> ""') as $r) {
            $overrides[$r['station_id']] = $r['sloid'];
        }
    }
    if (isset($overrides[$station])) return $overrides[$station];
    if (str_starts_with($station, '85')) return 'ch:1:sloid:' . ltrim(substr($station, 2), '0');
    return $station;
}

function out(string $msg): void {
    fwrite(STDOUT, '[' . date('H:i:s') . '] ' . $msg . PHP_EOL);
}
