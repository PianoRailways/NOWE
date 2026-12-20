# GTFS-Hilfen

- `import_gts.php` baut `transit.sqlite` (Fahrten, Verkehrstage, Betreiber) und `operators.json` aus den GTFS-Feeds der Fahrpläne 2026 und 2027. Nur per Konsole (`php GTFS/import_gts.php`). Das Zeitfenster steht oben im Skript (`WINDOW_FROM`, `WINDOW_TO`).
- `verkehrstage.php?sjyid=...` gibt die Verkehrstage einer Fahrt als JSON zurück. Varianten werden nur innerhalb derselben Zugnummer, desselben Betreibers, derselben GTFS-Linie und Richtung verglichen; eine SJYID bleibt auch bei abweichenden Routendaten zwischen Fahrplanfeeds zusammengeführt. Das Soll ist die Variante mit den meisten Tagen; unterschiedliche Fahrplan-Signaturen derselben SJYID werden pro Tag verglichen. Abweichungen: `stops` (andere Halte, rot), `times` (andere Zeiten, orange), `tracks` (anderes Gleis, hellgelb), `variant` (Unterschied unbekannt, wenn keine stop_times importiert wurden) (nur Importfenster, aktuell 01.09.2026 bis 30.04.2027).
- Die Websuche in `index.php` kann neben der datumsgebundenen Fahrtnummernsuche auch nach vollständigen oder partiellen SJYIDs suchen und zeigt die Betriebstage direkt aus `transit.sqlite` an.
- Die Fahrtnummernsuche lässt sich vor dem Suchen nach Zug, Tram, Bus und Linie filtern (Parameter `cat`, `line`; Daten aus `route_type` und `route_short_name` in `trips`). Bleibt genau eine Fahrt übrig, öffnet `index.php` sie direkt im Trip. Ältere Datenbanken ohne die beiden Spalten funktionieren weiter, ignorieren aber den Filter. Datenbank neu aufbauen, damit er greift.
- `generate_operator_mapping.py` erzeugt `../shared/operator-names.js` aus `agency.txt` (oder dem ganzen ZIP).
  Die `agency_id` entspricht der Zahl der OJP-Betreiberref (`ojp:801` = `801`).
  Neu ausführen, wenn Betreiber dazukommen: `python3 GTFS/generate_operator_mapping.py agency.txt`

`COMPARE_STOP_TIMES` in `import_gts.php` steuert, ob `stop_times.txt` gelesen wird (verlängert den Import). Der Halteabdruck trennt UIC-Gleise (`UIC:0:Gleis`) und SLOID-Gleissuffixe von der Haltestelle. Komprimierte Detaildaten zu Halten, Zeiten und Gleisen werden in `sig_detail` gespeichert und für die Abweichungsanzeige verwendet. Nach Änderungen an der Abdrucklogik oder Detailaufzeichnung muss die Datenbank neu aufgebaut werden.

Gleise in der Abweichungsanzeige: `import_gts.php` liest `platform_code` aus `stops.txt` in die Tabelle `platforms` (Haltestelle und internes Gleis zu Kundentext, z.B. `6:32` zu `12D-F`). `verkehrstage.php` liefert dazu `from_label`/`to_label`. Ohne Tabelle (alte Datenbank) zeigt die Oberfläche nur das Gleis ohne Perron. Datenbank neu aufbauen, damit die Kundentexte erscheinen.
Haltestellennamen: aus `stop_name` in `stops.txt` entsteht die Tabelle `stop_names` (SLOID oder UIC zu Name). `verkehrstage.php` liefert sie als `names` für alle Halte der Abweichungen, damit auch entfallene Halte mit Namen erscheinen. Dafür die Datenbank neu aufbauen.

`fahrplan.php` liefert den Soll-Fahrplan ohne API (nur Bahn, nur Importfenster) als JSON für das Modul `fahrplan/`: `?station=NAME&date=JJJJ-MM-TT&time=HH:MM&mode=dep|arr&limit=40` für Abfahrts- und Ankunftstafeln, `?sjyid=...&date=...` (oder `?id=...`) für eine Fahrt mit allen Halten, `?q=...` für Namensvorschläge. Liest `stop_trips`, `service_dates` und `sig_detail`, braucht also `COMPARE_STOP_TIMES = true` beim Import. Fahrten nach Mitternacht (Zeiten ab 24:00) erscheinen am Folgetag, in der Antwort steht der Betriebstag als `tripDate`.

`fahrplan.php` nimmt zusätzlich `until=HH:MM` (Ende des Zeitfensters, dann bis zu 1500 Zeilen). Der Tagesvergleich in `fahrplan/` nutzt das: dieselbe Tafel an zwei Tagen, Zuordnung der Züge über Zugnummer und Betreiber, markiert werden Züge nur an einem Tag, andere Zeiten und andere Gleise.

Der GTFS-Import übernimmt `routes.route_desc` als Gattung für die Badge-Klassifizierung (z. B. PE für PanoramaExpress), sofern der Feed sie liefert. Nach dieser Schemaänderung muss die Datenbank neu importiert werden.
