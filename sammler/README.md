# Fahrplan-Sammler

Sammelt Fahrpläne und Folgefahrten (Umläufe) für den Eisenbahnsim in einer SQLite-Datei, damit die API-Limits (50 pro Minute, 2000 pro Tag) kein Problem mehr sind: Was einmal geholt wurde, liegt in der DB. Nur Konsole (PHP 8, `pdo_sqlite`, `zip`, `curl`), keine Abhängigkeiten. Läuft auf dem Hetzner-Server wie `GTFS/import_gts.php`.

## Ablauf

```
cp config.example.php config.php          # Token: OJP_TOKEN / token.txt, FORMATION_TOKEN / formation_token.txt
php gtfs_import.php --region=region.json  # Fahrplan mit Halten, Zeiten, Gleisen aus dem GTFS
php plan_jobs.php --date=2026-12-15       # StopEvent-Jobs für die Endbahnhöfe der Region
php plan_jobs.php --date=2026-12-15 --formation   # Formation-Jobs, ein Request pro Zugnummer
php worker.php                            # arbeitet die Queue ab, hält die Limits ein
php successors.php --date=2026-12-15 --list       # Folgefahrten
php miku_todo.php --date=2026-12-15 --out=miku.csv  # Nummern für MIKU
php miku_todo.php --import=miku.csv       # ausgefüllte CSV zurückspielen, danach successors.php nochmals
php export_json.php --date=2026-12-15 --out=export.json
```

`region.json`: `{"stations": {"8508000": "Willisau", "8508001": "Gettnau"}}` oder eine Liste von Nummern. Importiert werden alle Bahn-Fahrten, die mindestens einen dieser Halte anfahren, mit all ihren Halten. Der GTFS-Import liest `stop_times.txt` zweimal (Region suchen, dann speichern), das dauert beim ganzen Jahresfeed ein paar Minuten.

`php worker.php --status` zeigt Queue und Verbrauch, `--loop` wartet bei aufgebrauchtem Budget, `--retry-failed` setzt Fehlschläge zurück, `--reparse` liest die gespeicherten Rohantworten neu ein, ohne die API zu fragen.

## Woher kommt was

| Quelle | liefert | Kosten |
|---|---|---|
| GTFS | Halte, Zeiten, Gleise, Verkehrstage, Linie, Betreiber, SJYID | keine |
| OJP StopEvent | Abfahrten mit allen Halten davor und danach (25 pro Request), Echtzeit-Plangleise, Fahrten, die im GTFS fehlen | 1 Request pro Seite |
| Formation API | Fahrzeug und dessen vorherige/nächste Fahrt: der echte Umlauf | 1 Request pro Zugnummer (bei unbekanntem Betreiber bis zu 8) |
| MIKU (von Hand) | Dienstzüge: Start, Ziel, Zeiten | CSV |

Ein StopEvent-Job zieht bei Bedarf selbst die nächste Seite nach (bis `--max-pages`, Standard 12). Die Hauptquelle für Folgefahrten ist die Formation. Wo sie fehlt, bewertet `successors.php` Ankunft und Abfahrt am selben Bahnhof (Wendezeit, Gleis, Betreiber, Rückfahrt, Linie) und ordnet jede Ankunft höchstens einer Abfahrt zu. Fahrten, bei denen die Formation ein anderes Ziel nennt, bleiben der Heuristik fern. Unsichere Zuordnungen sind mit `?` markiert.

## Limits

Gezählt wird in der DB (`api_call`), rollend über 60 s und 24 h, jeder Request zählt, auch Fehler. Das gilt über Läufe hinweg. Voreinstellung 40 pro Minute und 1500 pro Tag für OJP, damit NOWE selbst (gleicher Token) Platz hat. Die Formation API hat ein eigenes Kontingent (20 pro Minute, 1000 pro Tag), das Limit ist geschätzt. Bei HTTP 429 pausiert der Worker mindestens 30 s, bei 401/403 bricht er ab, ohne den Job zu verbrennen.

## Vergangene Tage

OJP liefert für vergangene Betriebstage nichts mehr, `plan_jobs.php` verweigert das ohne `--force`. Die bestehende `GTFS/transit.sqlite` hilft hier nicht: sie hat weder Halte noch Zeiten noch eine trip_id. Für zurückliegende Tage:

- Fahrplan und Heuristik aus einem älteren GTFS-Feed: `php gtfs_import.php --region=region.json --from=2026-03-01 --to=2026-06-30 fp2025.zip fp2026.zip` (der Feed-Schlüssel steht im Dateinamen, Feed `fp2025` ist in `config.example.php` vorbereitet, URL bitte prüfen).
- Alles, was der Sammler an dem Tag schon geholt hat (StopEvents, Formation, MIKU-Nachträge), bleibt in der DB und wird weiter verwendet. Der Sammler lohnt sich also vor allem, wenn er laufend sammelt.
- Ob die Formation API rückwirkend noch antwortet, ist ungeprüft. Der Formation-Plan wird deshalb nicht blockiert.

## MIKU und Dienstzüge

Nummern aus der Formation, die weder im GTFS noch in der API noch unter den MIKU-Nachträgen vorkommen, landen in `miku_todo` mit Bahnhof und Zeitfenster (Ankunft der Fahrt davor bis Abfahrt der Fahrt danach). `miku_todo.php --out` schreibt dazu eine CSV mit leeren Spalten `start_station`, `end_station`, `start_time`, `end_time`. Nach dem Import sind diese Züge Fahrten der Quelle `miku` und schliessen die Kette.

## Durchfahrten (grafapla, später)

Die Tabelle `trip_pass` ist vorbereitet (Fahrt, nach welchem Halt, Bahnhof, Zeit, Quelle). `export_json.php` gibt sie als `passes` mit aus. Befüllt wird sie noch von nichts.

## Annahmen, die noch an echten Daten zu prüfen sind

- Fahrzeugkennung in der Formation-Antwort: das Feld ist geraten (`vehicleProperties.vehicleNumber` und Verwandte). Die Rohantworten liegen in `api_result`, `worker.php --reparse` korrigiert das nachträglich.
- Formation-Antwort ohne Daten: HTTP 404 oder `formations` leer wird als "kein Betreiber getroffen" gewertet und führt zum nächsten Betreiber.
- Stationsnummer aus SLOID: `ch:1:sloid:3000` wird zu `8503000` (85 plus fünf Stellen). Weicht eine Station ab, in `station.sloid` die richtige SLOID eintragen, `refFromStation()` nimmt sie dann.
- Betreiber-Zuordnung für die Formation kommt aus `../formation-new/betreiber.txt`.
- Der Export ist neutral (JSON). Das Lua-Format des Simulators fehlt noch, dafür bräuchte ich eine echte Beispieldatei.

## Test

`sh tests/run.sh` baut ein kleines synthetisches Netz (GTFS-ZIPs, Mock-OJP, Mock-Formation) und läuft den ganzen Ablauf durch. Die Mock-API kann auch 429 liefern (`MOCK_LIMIT_MIN`).
