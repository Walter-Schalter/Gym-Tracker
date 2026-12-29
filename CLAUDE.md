# IRONLOG – Projektregeln für Claude Code

Gym- und Ernährungs-Tracker als **Offline-Web-App (PWA)** ohne Build-Schritt.
Online: https://walter-schalter.github.io/Gym-Tracker/ (GitHub Pages, Branch `main`, Wurzelordner).
Besitzer: Leon (Android, Galaxy S25 Ultra). Die App muss weiterhin auch auf dem iPhone laufen.
Das ist die Hauptversion. `Walter-Schalter/ironlog-test` ist der Teststand; dort liegt der Umbau 5.0.0, dessen Aussehen und Aufbau Leon nicht will (29.12.2026: „unordentlich und chaotisch“). Diese App bleibt die Grundlage: Aussehen und Aufbau so lassen, aus dem Teststand nur Rechnungen und einzelne gewünschte Funktionen übernehmen, nie ganze Dateien.

## Sprache und Zusammenarbeit
- Antworten, Commit-Texte, CHANGELOG und Texte in der App auf **Deutsch** (du-Form, Zahlen deutsch: 62,5 · 2.500).
- Leon programmiert nicht und liest meist auf dem Handy: Ergebnis zuerst, kurz, einfach, keine langen Schritt-Protokolle.
- Fertige, getestete Änderungen **direkt auf `main` pushen** (geht damit online) – ohne vorher zu fragen,
  außer Leon sagt vorher, dass noch nichts gepusht werden soll.
- **Keine Funktion darf verloren gehen.** Wird etwas ausgeblendet oder umgebaut, muss die Funktion woanders erreichbar bleiben.

## Aufbau
| Pfad | Inhalt |
| --- | --- |
| `index.html` | Gerüst, SVG-Symbole, Tab-Leiste, Start-Skript fürs Farbschema (kein Aufblitzen) |
| `css/theme.css` | Design-Tokens und die 9 Farbschemata (`data-theme`, helle mit `data-kind="light"`) |
| `css/base.css` | Bausteine: Buttons, Karten, Chips, Segmente, Felder, Listen, Sheets, Toast |
| `css/views.css` | Ansichten: Training, Statistik, Ernährung, Plan, Daten |
| `css/telemetry.css` | Heatmap, Recap, PR-Animation, Ernährungs-Werkzeuge |
| `css/design.css` | **Design „Pulse“ (ab 4.2.0)** – wird zuletzt geladen und legt das aktuelle Aussehen über alles. Aussehen ändern = hier ändern. |
| `js/app.js` | App: Zustand `S`, Ansichten `Views.*`, Aktionen `Actions['…']` (über `data-act`), Sheets |
| `js/constants.js` | `APP_VERSION`, `APP_BUILD`, `THEMES`, `CHANGELOG` („Was ist neu?“ in der App) |
| `js/trend.js`, `energy.js`, `plan-calendar.js` | Rechnen ohne Oberfläche: Gewichtstrend und Prognose, Trainings- und Tagesverbrauch, Kalender und Trainingstag/Ruhetag. Gründe und Quellen: `ironlog-test/docs/umbau/RECHNUNGEN.md` |
| `js/goal-plan.js`, `food-query.js` | Rechnen ohne Oberfläche: „Ziel ausrechnen“ (Dialog `openGoalPlan` in `app.js`) und Suche mit Menge („skyr 250“) |
| `js/storage.js` | IndexedDB `GymProgressDB` v1 |
| `js/utils.js`, `workout-math.js`, `charts.js`, `heatmap.js`, `recap.js`, `meal-templates.js`, `nutri-paste.js`, `ui-motion.js`, `week-review.js` | Hilfen, Rechnen (e1RM, PR), Diagramme, Heatmap, Recap-Bild, Mahlzeiten-Vorlagen, Nährwert-Import aus Text, Animationen, Wochenvergleich |
| `sw.js` | Service Worker: `BUILD` + vollständige `ASSETS`-Liste (Offline-Cache) |
| `tests/` | `logic.test.mjs`, `features.test.mjs` (node --test, mit `harness.mjs`), `e2e.mjs` (Playwright, echtes Chromium). Eigene Prüfskripte als `tests/_*` (per `.gitignore` ausgeschlossen) |
| `vendor/` | ZXing (Barcode-Scanner), lokal – keine CDNs |

Rendering: `html`-Template-Funktion maskiert alle Werte (`raw()` nur bewusst), `patch()` gleicht DOM per `data-key` ab
und erhält Fokus/Eingaben, Ereignisse laufen über Delegation (`data-act` → `Actions`, `data-change` → `Changes`).

## Feste Regeln
1. **Datenbank:** IndexedDB `GymProgressDB` Version 1 und ihre Stores/Schlüssel **nie ändern**, ohne vorher zu fragen.
   `ironlog-test` liegt unter derselben Adresse `walter-schalter.github.io`, hat seit 4.7.1 aber eigene Namen (`IronlogTestDB`,
   `ironlogtest_…`). Diese Namen beim Übernehmen von Code aus dem Teststand **nie** hierher kopieren, sonst wirkt die App leer.
2. **Backup:** Format `IRONLOG_GYM_TRACKER` v10 muss einspielbar bleiben; neue Felder nur optional.
3. **Offline-first:** keine CDNs, keine Web-Schriften, keine externen Skripte. Einzige Netzquelle: Open Food Facts auf Tipp.
4. **Build-Kennung überall gleich** (Format `X.Y.Z-pulse`):
   `index.html` (meta `ironlog-build`), `js/constants.js` (`APP_VERSION` + `APP_BUILD`), `sw.js` (Kopfkommentar + `const BUILD`),
   `package.json` (`version`, hier ohne „-pulse“: `X.Y.Z`), `tests/features.test.mjs` (Erwartung). Ohne neue Build-Kennung bekommen Handys mit
   installiertem Service Worker die Änderung nicht.
5. **Neue Dateien** unter `css/` oder `js/` immer in `sw.js` → `ASSETS` eintragen (ein Test prüft das).
6. **Zahlen aus Eingaben** immer über `parseNum` (Komma!) bzw. `parseKcal` (Tausenderpunkt), nie `Number()`.
7. Korrekturen klein und gezielt halten, keine großen Umbauten ohne Auftrag. Neue Funktionen und Design dagegen hochwertig und mit eigenen Ideen. Satzpause nur als stille Zeit in der Satz-Marke (`.set-since`, ab 4.8.0): nie Ton, Vibration, Countdown, Farbe, Hinweis oder Platzbedarf.
8. Android (Chrome, Samsung Internet) zuerst, iPhone muss weiter gehen: Tippflächen ≥ 44 pt, Eingabefelder ≥ 16 px Schrift, Safe Areas, prüfen bei 320/390/412/440 pt,
   hell und dunkel. Helle Schemata: `color-scheme: only light` (sonst färben Android-Browser die Seite selbst um).
9. Kontraste: Text ≥ 4,5 : 1 in **jedem** der 9 Farbschemata (die Browser-Tests messen das).

## Tests
```bash
npm test                                   # Logik-Tests (node --test), ca. 1 s
npm i --no-save playwright@1 && npx playwright install chromium   # einmalig, nur wenn kein Chromium da ist
E2E_ONLY="Gewichtsziele" npm run test:e2e   # nur Browser-Tests mit diesem Text im Namen
npm run test:e2e                           # alle Browser-Tests, ca. 3–7 min
```
Beim Arbeiten nur die passenden Tests, alle Browser-Tests **einmal** am Ende. Änderungen, die nur `*.md` betreffen, brauchen weder
Browser-Tests noch eine neue Version.
Nichts pushen, solange ein Test rot ist. Jede Fehlerkorrektur bekommt nach Möglichkeit einen Test, der ohne sie fehlschlägt.
GitHub Actions (`.github/workflows/tests.yml`) führt beide Stufen bei jedem Push aus.

## Neue Version veröffentlichen (Kurzform)
1. Build-Kennung an allen Stellen aus Regel 4 erhöhen.
2. Eintrag oben in `CHANGELOG` (`js/constants.js`, für „Was ist neu?“) **und** in `CHANGELOG.md`.
3. `npm test` und `npm run test:e2e` grün.
4. Commit auf Deutsch, push auf `main`; nach ca. 1 min prüfen: `https://walter-schalter.github.io/Gym-Tracker/sw.js` zeigt die neue `BUILD`.
