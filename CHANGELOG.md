# IRONLOG – Änderungen

In der App: **Daten › Version · Was ist neu?**

## 4.0.2 – 02.12.2026
- **Quiet Luxury Redesign:** Echte OLED-Tiefe mit feinen eloxierten 1px-Top-Light-Haarlinien und abgestimmten Surface-Tönen über alle 9 Farbschemata.
- **Typografie & Satz-Tabelle:** Präzise Neo-Grotesk-Telemetrie mit durchgehenden `tabular-nums`, aufgeräumten Übungskarten, edlen Focus-States und sanften Check-Animationen.
- **Physik & Harmonie:** Gleitende Active-Pill in Tab-Leiste und Segmented Controls, weiche Fortschrittsring-Animation, Backdrop-Blur-Sheets mit Feder-Physik sowie harmonisierte Statistik- und Ernährungsansichten.

## 4.0.1 – 02.12.2026
- **Cleanup:** Scheibenrechner und Progressions-Hinweise („Nächstes Ziel“) entfernt; Live-PR-Erkennung & -Animation, Muskel-Heatmap, Konsistenz & Symmetrie, Workout-Recap und Ernährungs-Power-Ups bleiben erhalten.

## 4.0.0 – 02.12.2026
- **Modulare ES-Architektur:** Sauber getrennte CSS-Ebenen (`css/theme.css`, `base.css`, `views.css`, `telemetry.css`) und ES-Module (`js/*.js`) mit vollständiger Offline-Precache-Liste in `sw.js`.
- **OLED-Telemetrie & Motion-System:** Subtile Rim-Kontraste, dynamischer `--accent`-Glow in allen 9 Farbschemata, animierte Zahlen-Counter und Live-PR-Schockwelle beim Abhaken neuer Bestwerte.
- **Interaktive SVG-Muskel-Heatmap:** Vorder- und Rückansicht unter **Statistik › Körper** mit Wochen- und 4-Wochen-Volumen sowie Detail-Ansicht pro Muskelgruppe.
- **Progression & Scheibenrechner:** Intelligente Hinweise zum nächsten e1RM-Rekord direkt in jeder Übungskarte plus Hantelscheiben-Rechner (`kg`) mit SVG-Darstellung.
- **Shareable Workout-Recap & Symmetrie:** PNG-Telemetrie-Karten (1080×1350) nach Abschluss oder im Verlauf sowie 12-Wochen-Konsistenz und Push/Pull- bzw. Ober-/Unterkörper-Balance.
- **Ernährung Power-Ups:** 1-Tipp-Mahlzeiten-Vorlagen und Restbudget-Makro-Matcher unter **Ernährung**.

## 3.5.1 – 02.12.2026
- Drei weitere Farbschemata aus „ironlog-test“: Rot, Gelb und Orange (Grün, Blau und Lila gab es bereits als Graphit,
  Ozean und Violett).

## 3.5.0 – 02.12.2026
- **Farbschema** wählbar unter Daten: Graphit (Standard), Ozean, Violett, Limette und die hellen Schemata Papier und Sand.
  Die ganze App stellt sich sofort um; die Wahl wird auf dem Gerät gemerkt (kein Teil des Backups).
- Alle Farben hängen jetzt an Variablen; Kontraste sind je Schema nachgemessen (Text mindestens 4,5 : 1).
- Helle Schemata auf dem iPhone als Home-Bildschirm-App: dunkler Streifen hinter der Statusleiste, damit Uhr und Akku
  lesbar bleiben.

## 3.4.0 – 02.12.2026
- **Gewichtsziele:** Zielgewicht und beliebig viele Zwischenziele unter Statistik › Körper (anlegen, ändern, löschen).
  Die Richtung (Ab- oder Zunahme) ergibt sich aus aktuellem Gewicht und Ziel; erreichte Etappen werden mit Datum abgehakt.
- **Trend:** Gewichts-Check-ins der letzten 28 Tage, exponentiell geglättet (10 % je Tag, wie in „The Hacker's Diet“),
  Rate in kg/Woche per Ausgleichsgerade. Mindestens 5 Check-ins über 10 Tage.
- **Prognose:** vereinfachtes Modell nach Hall et al. (Lancet 2011, Grundlage des NIH Body Weight Planner) – das Tempo
  lässt mit der Zeit nach. Ausgabe als Spanne („ca. 9–11 Wochen“) mit voraussichtlichem Datum und Fortschrittsbalken.
  Quelle und Vergleich mit der einfachen Hochrechnung stehen in der App unter „So wird gerechnet“.
- **Kachel „Gewicht“:** nächstes Ziel, Restabstand, ungefähre Restzeit; Antippen öffnet alle Ziele.
- **Sonderfälle:** zu wenige Messungen, Stillstand (unter 0,1 kg/Woche), Trend in die falsche Richtung oder Ziel jenseits
  des Plateaus zeigen einen Hinweis statt einer Zahl.
- Ziele sind Teil des Backups (Export, Wiederherstellen, Teil-Import).
- Neu: „Was ist neu?“ unter Daten.

## 3.3.2 – 02.12.2026
- Barcode-Scanner liest auch leicht unscharfe Strichcodes; Autofokus und Zoom, wo das Gerät es erlaubt.

## 3.3.1 – 02.12.2026
- Titel in der Kopfleiste auf dem iPhone wieder scharf.

## 3.3.0 – 02.12.2026
- iPhone-Prüfung: Speichern-Knopf in langen Formularen bleibt sichtbar, größere Tippflächen, keine abgeschnittenen
  Beschriftungen, bessere Lesbarkeit.

## 3.2.0 – 01.12.2026
- Unabhängige Codeprüfung für iPhone, Samsung/Android und Rechenlogik mit zahlreichen Korrekturen.
- Barcode-Erkennung ohne Internet, genauerer Samsung-Health-Import, stabilere Verbrauchsschätzung.

## 3.1.0 – 01.12.2026
- Neues Design für alle Ansichten.
