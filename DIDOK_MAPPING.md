# DiDok-Mapping zu Stellwerksim-Stationen

Live-Quellen wurden am 2026-12-05 abgerufen. Die fünf Quellen sind in der Reihenfolge aus
[`script/didok-sources.js`](./script/didok-sources.js) aufgeführt; der Abruf läuft über
[`didok-proxy.php`](./didok-proxy.php), dessen Allowlist dieselben URLs enthält.

## Mapping-Dateien

**Externe JSON-Quellen:**

- [custom.json](https://tragic.stellwerksim.ch/didok/custom.json)
- [ch.json](https://tragic.stellwerksim.ch/didok/ch.json)
- [libero.json](https://tragic.stellwerksim.ch/didok/libero.json)
- [zvv.json](https://tragic.stellwerksim.ch/didok/zvv.json)
- [awelle.json](https://tragic.stellwerksim.ch/didok/awelle.json)

**Lokale Dateien:**

- [`script/didokMappingNOWE.js`](./script/didokMappingNOWE.js): lokales Kürzel-zu-Namen-Mapping.
- [`demo/didokMappingNOWE.js`](./demo/didokMappingNOWE.js): Demo-Kopie; ihre ersten zehn
  Einträge stimmen mit denen der Script-Datei überein.
- [`bp/didok.json`](./bp/didok.json): lokaler DiDok-Betriebspunkt-Datensatz.
- [`bp/didokall.json`](./bp/didokall.json): erweiterter lokaler DiDok-Datensatz.

Die beiden `bp`-JSON-Dateien werden von [`bp/index.html`](./bp/index.html) separat verwendet;
sie gehören nicht zur externen Quellenliste von `didok-sources.js`.

## Erste zehn Einträge je Mapping-Datei

**custom.json**
```json
"FOER": "Zürich, Förrlibuckstrasse",
"SUEP": "Kriens, Südpol",
"PSQ": "Zürich, Pass. Sihlquai",
"LUBF": "Luzern, Bahnhof",
"STL": "Saint-Louis (Haut-Rhin)",
"VIG": "Vignogn, vitg",
"SUDO": "Sumiswald, Dorfgasse",
"GURKE": "Kilchberg ZH, Schwelle",
"FWF": "Otelfingen",
"LOSL": "Lörrach-Stetten",
```

**ch.json**
```json
"AA": "Aarau",
"AA1": "Aarau Aussenstelle 1",
"AAAS": "Aarau/Suhr (Abzw)",
"AAGB": "Aarau GB",
"AANT": "Aarauer Stadttunnel",
"AAO": "Aarau Ost (Abzw)",
"AARH": "Aarwangen Hard",
"AARS": "Aarwangen Schloss",
"AARV": "Aarwangen Vorstadt",
"AARW": "Aarwangen",
```

**libero.json**
```json
"ABE": "Aarberg, Post/Bahnhof",
"AAZE": "Aarberg, Aarezelg",
"AABE": "Aarberg, Bernfeld",
"AABF": "Aarberg, Bielstr/Friedhof",
"AABI": "Aarberg, Bifang",
"AAMU": "Aarberg, Murtenstrasse",
"AANI": "Aarberg, Nidaustrasse",
"AASC": "Aarberg, Schwimmbad",
"AASP": "Aarberg, Spital",
"MIB": "Meiringen Alpbach 812",
```

**zvv.json**
```json
"FOER": "Zürich, Förrlibuckstrasse",
"PSQ": "Zürich, Pass. Sihlquai",
"HOHE": "Zürich, Hohenklingensteig",
"BALN": "Zürich Altstetten, Bahnhof Nord",
"TONA": "Zürich, Toni-Areal",
"AUBR": "Zürich, Aubrücke",
"BOEO": "Zürich, Bahnhof Oerlikon Ost",
"LEUT": "Zürich, Leutschenbach",
"RIED": "Zürich, Riedbach",
"GENO": "Zürich, Genossenschaftsstrasse",
```

**awelle.json**
```json
"AA": "Aarau",
"RoGe": "Aarau Rohr, Gemeindehaus",
"RoQu": "Aarau Rohr, Quellhölzli",
"RoRi": "Aarau Rohr, Rigistrasse",
"RoSa": "Aarau Rohr, Salamatt",
"RoUd": "Aarau Rohr, Unterdorf",
"AaTo": "Aarau Torfeld",
"AaAr": "Aarau, Aarenau",
"AaAa": "Aarau, Aarepark",
"AaAc": "Aarau, Achenbergstrasse",
```

**`script/didokMappingNOWE.js` und `demo/didokMappingNOWE.js`** — gemeinsame erste zehn
Mapping-Einträge:
```js
'AA': 'Aarau',
'AA1': 'Aarau Aussenstelle 1',
'AAAS': 'Aarau/Suhr (Abzw)',
'AAGB': 'Aarau GB',
'AANT': 'Aarauer Stadttunnel',
'AAO': 'Aarau Ost (Abzw)',
'AARH': 'Aarwangen Hard',
'AARS': 'Aarwangen Schloss',
'AARV': 'Aarwangen Vorstadt',
'AARW': 'Aarwangen',
```

**`bp/didok.json`** — erste zehn `betriebspunkte`:
```json
{"abk":"AD","bezOff":"Aadorf","bpUic":8506013,"qosBitfeld":8921713}
{"abk":"AA","bezOff":"Aarau","bpUic":8502113,"qosBitfeld":9184249}
{"abk":"AAGB","bezOff":"Aarau GB","bpUic":8502136,"qosBitfeld":533024}
{"abk":"ABE","bezOff":"Aarberg","bpUic":8504404,"qosBitfeld":8921713}
{"abk":"ABO","bezOff":"Aarburg-Oftringen","bpUic":8502000,"qosBitfeld":8921713}
{"abk":"ATOS","bezOff":"Aareschlucht Ost (Bahn)","bpUic":8530801,"qosBitfeld":525920}
{"abk":"MRSS","bezOff":"Aareschlucht West","bpUic":8530760,"qosBitfeld":534112}
{"abk":"AAT","bezOff":"Aathal","bpUic":8503124,"qosBitfeld":8921697}
{"abk":"AEF","bezOff":"Aefligen","bpUic":8508085,"qosBitfeld":533105}
{"abk":"AE","bezOff":"Aesch BL","bpUic":8500117,"qosBitfeld":8921713}
```

**`bp/didokall.json`** — erste zehn `betriebspunkte`:
```json
{"bezOff":"Davos Monstein, Hofweg","bpUic":8519686}
{"abk":"ATOR","bezOff":"Aarau Torfeld","bpUic":8519685,"qosBitfeld":533600}
{"abk":"GRIL","bezOff":"En Grillon (diag)","bpUic":8519694}
{"abk":"VERX","bezOff":"Vernex (diag)","bpUic":8519695}
{"abk":"GEVO","bezOff":"Genève Voie-Creuse","bpUic":8519692,"qosBitfeld":533024}
{"abk":"TAPI","bezOff":"Taillepied (diag)","bpUic":8519693}
{"abk":"RAN","bezOff":"Ranconnex","bpUic":8519698}
{"abk":"PRAM","bezOff":"Pramont","bpUic":8519697}
{"abk":"OSAM","bezOff":"Oberentfelden Süd","bpUic":8519706}
{"abk":"FCKS","bezOff":"Frick Süd (Spw)","bpUic":8519740}
```

## Felder und UIC-zu-Kürzel

- `bpUic`: DiDok-Betriebspunkt-UIC; `abk`: Stellwerksim-/Betriebspunkt-Kürzel;
  `bezOff`: Bezeichnung/Name.
- `qosBitfeld` ist ein numerisches Feld, das der Code nicht als Gleisangabe interpretiert.
  Ein Gleisfeld gibt es in diesen Mapping-Datensätzen nicht.
- In [`bp/didok.json`](./bp/didok.json) ist die Zuordnung für Langenthal als ein Datensatz
  abgelegt:
  ```json
  {"abk":"LTH","bezOff":"Langenthal","bpUic":8508100,"qosBitfeld":9183865}
  ```
- [`bp/index.html`](./bp/index.html) sucht in den Datensätzen nach Kürzel, Name oder UIC
  und zeigt die Werte desselben Eintrags gemeinsam an:
  ```js
  const matches = betriebspunkte.filter(bp =>
      bp.bezOff.toLowerCase().includes(val) ||
      bp.abk.toLowerCase() === val ||
      bp.bpUic.toString().includes(val)
  );
  ```
- Das ist **keine direkte UIC-Auflösung im `script/`-Mapping**. [`script/didok-sources.js`](./script/didok-sources.js)
  mappt Kürzel auf Namen. In [`script/app.js`](./script/app.js) wird `resolveAbbreviation(q)`
  aufgerufen; der numerische Sonderfall setzt ebenfalls voraus, dass zuvor ein Name gefunden
  wurde. Damit wird `8508100` dort nicht anhand von `bp/didok.json` zu `LTH` aufgelöst.

## Mehrfach- und Nulltreffer

- `bp/didokall.json` enthält gleichlautende Namen mit verschiedenen Kürzeln und UICs, z. B.
  **Schaffhausen** (`SHDB`/`8014486`, `SH`/`8503424`). Das sind unterschiedliche
  Betriebspunkt-Datensätze.
- Ein Kürzel kann mehrere Namen haben: der Mapping-Code akzeptiert String- oder Array-Werte.
  Zum Beispiel ist `VIG` im lokalen Mapping mit zwei Namen hinterlegt.
- `resolveAbbreviations()` liefert bei unbekanntem Kürzel `[]`; `resolveAbbreviation()` liefert
  `null`. Die Autovervollständigung versucht dann die Stations-API und zeigt bei ausbleibendem
  API-Treffer „Keine Treffer“.
