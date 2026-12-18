# Dateien aus einem Commit deployen

Die folgenden Schritte übertragen nur Dateien, die sich zwischen einem Commit und
dessen erstem Eltern-Commit geändert haben. Das funktioniert auch für Merge-Commits.

## Werte setzen

Im Terminal im Repository-Hauptverzeichnis den Commit und die eigenen SSH-Zielwerte
eintragen:

```zsh
COMMIT='<commit-hash>'
SSH_TARGET='BENUTZER@HOST'
WEB_ROOT='/PFAD/ZUM/WEBROOT'
```

`SSH_TARGET` ist das SSH-Ziel im Format `Benutzer@Host`. `WEB_ROOT` ist das
Zielverzeichnis auf dem Server. Keine Passwörter in die Befehle schreiben; SSH fragt
bei Bedarf interaktiv danach.

## Änderungen prüfen

Vor der Übertragung die Liste prüfen. `--no-pager` verhindert, dass die Ausgabe in
`less` geöffnet wird:

```zsh
git --no-pager diff --stat "$COMMIT^1" "$COMMIT"
git --no-pager diff --name-status "$COMMIT^1" "$COMMIT"
```

Nur fortfahren, wenn Commit und Dateiliste stimmen.

## Übertragen

```zsh
setopt pipefail
git diff --name-only -z "$COMMIT^1" "$COMMIT" |
  xargs -0 git archive --format=tar "$COMMIT" -- |
  ssh "$SSH_TARGET" "tar -xf - -C '$WEB_ROOT'"
```

Die Dateiinhalte kommen direkt aus dem Commit, nicht aus dem lokalen Arbeitsbaum.
`-z` und `xargs -0` schützen Dateinamen mit Leerzeichen.

Dieses Vorgehen überträgt hinzugefügte und geänderte Dateien. Im Commit gelöschte
Dateien werden auf dem Server nicht automatisch entfernt und müssen separat behandelt
werden.
