# IRONLOG – Änderungen

In der App: **Daten › Version · Was ist neu?**

## 4.1.0 – 02.12.2026
Grundlage ist ab jetzt die Version 4.0.2-luxury (Walter-Schalter/ironlog-test). Dazu:
- **Unterarm und Unterschenkel (Waden)** im Check-in – wie Oberarm und Oberschenkel entspannt und angespannt,
  zusammen oder links/rechts getrennt. Figur, „Aktuelle Maße“, Check-in-Verlauf und Backup führen sie; ohne diese
  Maße sieht die Figur aus wie bisher. Gleiche Schlüssel wie in IRONLOG2 3.6 (forearm*, calf*), vorhandene Werte
  bleiben erhalten. Beim Bearbeiten eines Check-ins bleiben ausgeblendete Seitenwerte erhalten.
- **Fehler behoben** (unabhängige Prüfung):
  - Ernährung: „Buchen“ im Restbudget-Matcher und „Eintragen“ bei Mahlzeiten-Vorlagen brachen mit einem Fehler ab.
  - Bestwerte: Eingaben mit Komma (62,5) wurden nicht erkannt; „Gewichts-PR“ zeigte das e1RM statt der Last;
    dieselbe Leistung wurde mehrfach gefeiert (Wiederholung, gleiche Übung zweimal, Abhaken in anderer Reihenfolge);
    bei kleinen Lasten zählte eine Wiederholung mehr nicht; beim Bearbeiten zählten spätere Einheiten mit; neue
    Höchstlast fehlte im Recap; Druckwelle fehlte, wenn die Übung nach dem letzten Satz zuklappt.
  - Recap: auf dem iPhone über das Teilen-Menü, ein Export pro Tippen, verweigertes Teilen zeigt das Bild zum
    Gedrückt-halten; Android-App zeigt das Bild statt eines wirkungslosen Downloads; helle Farbschemata mit lesbarem
    Akzent auf der dunklen Karte; Top-Übungen nach Arbeitssätzen; kein Recap für reine Aufwärm-Einheiten und erst
    nach dem Speichern von Änderungen; lange Namen kürzen nicht mehr den Bestwert.
  - Zielgewicht auf die andere Seite des aktuellen Gewichts galt sofort als erreicht; Gewichtstrend und Prognose
    waren nach Wiegepausen verzerrt; Hinweistexte der Prognose passen zum Stand.
  - „Alles zurücksetzen“ ließ Mahlzeiten-Vorlagen und Zielgewicht stehen.
  - Scanner: Die zweite Kamera blieb an, wenn er beim Umschalten auf die Makrokamera geschlossen wurde.
  - Kleine iPhones: Verlauf-Knöpfe abgeschnitten (Löschen bei Einheiten mit Recap jetzt als Symbol),
    „Ober-/Unterschenkel“ trennt an der Wortfuge, „Nochmal eintragen“ nicht mehr angeschnitten.
- Tests: neue Logik-, Modul- und Browser-Tests für alle Punkte.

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
