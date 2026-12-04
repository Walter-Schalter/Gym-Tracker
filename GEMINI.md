# Projektregeln für IRONLOG

- Dies ist eine Offline-Web-App (PWA). Aufbau (Dateien unter `css/`, `js/`, `sw.js` usw.): siehe Tabelle in `CLAUDE.md`.
- Ignoriere den Ordner `android/` komplett.
- Neue Dateien nur, wenn nötig – und dann in `sw.js` → `ASSETS` eintragen.
- Verändere niemals die bestehende IndexedDB-Struktur (gespeicherte Trainingsdaten), ohne vorher ausdrücklich zu fragen.
- Mache immer nur gezielte, kleine Änderungen genau an der angefragten Stelle. Schreibe niemals die gesamte `index.html` neu.