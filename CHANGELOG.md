# IRONLOG – Änderungen

In der App: **Daten › Version · Was ist neu?**

## 4.10.0 – 29.12.2026
- **Ziel ausrechnen:** Unter Plan › Ernährung wählst du Abnehmen, Halten oder Zunehmen und das Tempo. Daraus entstehen Kalorien und Makros, auf Wunsch getrennt für Trainingstage und Ruhetage. Dein Eiweißziel bleibt, „Rückgängig“ stellt das alte Ziel wieder her.
- **Suche mit Menge:** „skyr 250“ oder „2 stück banane“ zeigt gleich die passenden Werte. Beim Antippen ist die Menge schon eingetragen.

## 4.9.0 – 29.12.2026
- **Kalender:** „Offen“ sind nur noch verpasste geplante Trainings. Pausentage zählen von selbst, und was du an einem anderen Tag nachgeholt hast, gilt als erledigt.
- **Kalorienziel:** Pausentage bekommen das Ziel für Ruhetage, nicht mehr das für Trainingstage.
- **Gewichtstrend:** läuft der Waage nicht mehr hinterher. Zahl, Linie und Prognose kommen jetzt aus derselben Rechnung. Ein Ziel gilt als erreicht, sobald der Trend dort ist.
- **Trainingsverbrauch:** war zu hoch geschätzt und ist jetzt niedriger. Der Wert für Trainingstage sinkt dadurch, der für Ruhetage steigt etwas.
- Deine Einträge bleiben unverändert, nur die Auswertungen rechnen genauer.

## 4.8.1 – 28.12.2026
- **Korrektur:** Die Zeit seit dem letzten Satz läuft nur noch bei einer Übung und bleibt dort, auch beim Verschieben oder Tauschen von Übungen.

## 4.8.0 – 28.12.2026
- **Zeit seit dem letzten Satz:** steht klein unter der Satznummer beim nächsten offenen Satz und bleibt nach dem Abhaken dort stehen. Kein Ton, kein Vibrieren, kein Hinweis; nach 20 Minuten verschwindet sie von selbst.

## 4.7.2 – 27.12.2026
- Adresse in einem Hinweis und die Begrüßung beim ersten Start stimmen jetzt (dort stand noch „IRONLOG 2.0 – Das ist neu“).
- Aufgeräumt: ungenutzter `android/`-Ordner entfernt.

## 4.7.1 – 27.12.2026
- **Korrektur bei Körpergewicht-Übungen:** Alte Sätze (nur Zusatzgewicht) und neue Sätze mit Gesamtgewicht werden nicht mehr direkt verglichen – keine falschen PRs nach dem Einschalten, Wochenstand und Verlauf springen nicht mehr. Alte Werte siehst du im Verlauf als eigene Linie.
- **Mehr Schutz für deine Daten:** Ist der Ersatzspeicher beschädigt, wird er nicht mehr überschrieben – du bekommst stattdessen eine Meldung.

## 4.7.0 – 24.12.2026
- **Ernährung › Tracking – „Import“ neben „Daily“:** Nährwerte aus der Zwischenablage oder als Text einfügen, in der Vorschau prüfen und speichern. Erkennt Text mit Bezeichnungen (ein- oder mehrzeilig, optional mit Name) und die Kurzform `1250, 110, 45, 55, 8` (Kalorien, Kohlenhydrate, Eiweiß, Fett, Ballaststoffe).
- **Entfernt:** Restbudget-Matcher.

## 4.6.0 – 11.12.2026
- **Körpergewicht automatisch mitrechnen (Klimmzüge, Dips, Push-Ups):** An jeder Übung und jedem Gerät (auch nachträglich beim Bearbeiten) lässt sich „Körpergewicht mitrechnen“ aktivieren – mit frei eintragbarem Prozent-Anteil (Standard 100 %), Kleidungs-Zuschlag (Standard 1,5 kg) und optionalem Gürtel (+1 kg).
- **Alle 3 Werte im Training auf einen Blick:** Du tippst nur noch dein Zusatzgewicht (`+ kg`) ein; Basis (vom Gewicht am Trainingstag aus *Körper*), Zusatz und Gesamtgewicht werden direkt am Satz angezeigt und sauber für Volumen, Bestwerte & Wochenstand gerechnet.

## 4.5.1 – 11.12.2026
- **Aufgeräumte Übersicht in allen Tabs (einklappbare Detailkarten):** Detailkarten wie Wochenplan, Muskelgruppen-Volumen, Konsistenz & Symmetrie, Bestwerte, Geräte-Verlauf, Aktuelle Maße, Körper-Analyse (Figur & Heatmap), Tageswerte unter Ernährung sowie das Farbschema unter Daten starten jetzt eingeklappt mit kompakter Zusammenfassung und öffnen sich bei Bedarf mit einem Tipp.

## 4.5.0 – 11.12.2026
- **Statistik › Fortschritt – „Wochenstand“:** Neuer aktiver Wochenvergleich für echte Trainingswerte (Gewicht, Wiederholungen inkl. Partials und Volumen – ohne geschätztes 1RM). Standardmäßig als Hauptansicht unter Fortschritt, jederzeit umschaltbar auf den gewohnten Übungsverlauf.
- **3 Vergleichs-Modi:** Vergleich gegen die **Vorwoche** (mit automatischem Rückfall auf die letzte Einheit davor bei Pause/Krankheit), den **Ø der letzten 4 aktiven Wochen** oder jede beliebige **Kalenderwoche** (z. B. KW 16 vs. KW 50).
- **Nachhol-Erkennung:** Wenn eine geplante Einheit an einem anderen Wochentag nachgeholt wird (z. B. Montag-Push am Mittwoch), erkennt der Wochenstand das automatisch („Mi nachgeholt“) und vergleicht sauber mit dem passenden Split.
- **Übersichtlicher Aufbau:** Wochen-Puls mit Stärker/Stabil/Schwächer-Balken und Volumen-Delta, Plan-Status, Muskelgruppen-Balken mit Vergleichs-Marker sowie filterbare, aufklappbare Übungsdetails.

## 4.4.1 – 08.12.2026
- **Geschätzter Tagesverbrauch deutlich ruhiger & genauer:** Statt empfindlicher Tag-zu-Tag-Differenzen wird nun die gesamte kumulative Kalorienbilanz per robuster Ausgleichsrechnung (Huber-Ausreißerschutz + weiche Zeitgewichtung) auf alle Wiegungen gelegt – einzelne frühe oder späte Wiegezeiten führen nicht mehr zu 200+ kcal Sprüngen.

## 4.4.0 – 04.12.2026
- **Ernährung – Daily-Menü (statt Vorlagen & Einzel-Creatine):** Eigene Haken (z. B. Creatine, Omega 3, Vitamin D) mit eigenem Rhythmus anlegen (täglich, alle X Tage oder ausgewählte Wochentage); geplante Tage laufen automatisch weiter und werden erst am fälligen Tag zum Abhaken freigegeben.
- **Ernährung – Mahlzeiten-Serie:** Kleine Flamme direkt neben dem Datum zeigt die Serie an aufeinanderfolgenden getrackten Tagen.
- **Tab-Leiste:** Umschlossene Akzent-Kapsel rund um Symbol und Beschriftung aus `ironlog-test` übernommen.

## 4.3.0 – 04.12.2026
- **Ernährung – Daily Creatine Haken:** Direkt im Tagesstand abhakbar (pro Tag unabhängig speicherbar, inkl. Backup und Anzeige in der Übersicht).
- **Ruhigeres & farbenfroheres Design:** Harmonische Partnerfarben je Farbschema, dezenter Lichtschimmer im Hintergrund, zweifarbige Verläufe auf Fortschrittsringen, Diagrammen, Makro- und Volumenbalken sowie sanftere Übergänge bei Tab-Wechseln und Sheets.

## 4.2.3 – 04.12.2026
Prüfung aller Arbeiten vom 04.12. durch einen unabhängigen Prüf-Agenten; nur bestätigte Funde behoben, je mit Browser-Test:
- **Seite zu breit / Tab-Leiste weg (Android):** Wechsel Statistik › Verlauf → Ernährung weitete den Layout-Viewport auf
  ~720 px (die Segment-Kapsel glitt beim Wechsel 4 → 2 Segmente über den Rand). `.seg { overflow: hidden }`.
- **Gewählte Chips fast unsichtbar (1,1 : 1):** `.panel/.card .chip` aus design.css überdeckte `.chip.is-selected`.
- **Hinweise und Verlauf-Symbole ohne Farbe:** `.notice`/`.row-icon` aus design.css überdeckten die Varianten (warn/success/danger, skip/sick).
- **Rot** `#ff5a64` statt `#ff3b47` (Akzent-Text auf getönten Flächen war 4,1–4,3 : 1); Heatmap-Chip-Zahl ohne Transparenz.
- **Fortschrittsring** in rem (wächst mit großer Schrift); Datum über dem Titel bricht nicht zwischen „4.“ und „Dezember“.
- **Erzwungener Dunkelmodus:** zusätzlich `<meta name="color-scheme" content="only …">`; Browser-Test mit Chromium-Auto-Dark.
  Samsung Internet ignoriert jede Abmeldung → Hinweis unter Daten › Farbschema (nur in Samsung Internet sichtbar).
- **Tab-Kapsel** ohne `100vw` (Prozent der Leiste + clip-path) – exakt auch mit Scrollbalken, Querformat, iPad.
- Tippflächen: Segment-Knöpfe 44 pt, Heatmap-Chips höher; Tab-Beschriftung kürzt bei großer Schrift mit „…“.
- Aufgeräumt: tote Regeln (`--system-dark`, `.machine-note.is-empty`, Doppelregel); CLAUDE.md/GEMINI.md an den Aufbau angeglichen.
- Neue Browser-Tests: Kontrast im gerenderten DOM (9 Schemata × alle Bereiche), erzwungener Dunkelmodus, Tab-Kapsel (3 Größen),
  Seitenbreite nach Bereichswechsel, Samsung-Hinweis.

## 4.2.2 – 04.12.2026
- **Farbschema Rot:** klares Rot (#ff3b47) statt Korallrot – war auf Android-Handys kaum von Orange zu unterscheiden.
- **Training:** Leere Einstellungs-Notiz wird ausgeblendet (wie früher); neu im „…“-Menü der Übung: „Einstellung notieren“.
- **Erzwungener Dunkelmodus** (Samsung Internet, Chrome „Dunkles Design für Websites“): `color-scheme: only …` meldet die App davon ab.

## 4.2.1 – 04.12.2026
- **Fortschrittsring:** „von 11“ ragte auf dem iPhone (SF Pro Rounded) über den Ring – Ring jetzt 84 statt 72 pt, Beschriftung kleiner.
- **Datumszeile** über dem Titel in normaler Schreibweise statt GROSSBUCHSTABEN – bricht seltener um.

## 4.2.0 – 04.12.2026
Neues Design „Pulse“ – alle Funktionen, Daten und Farbschemata bleiben unverändert:
- **Neue Datei `css/design.css`** (wird als letzte geladen): legt das neue Erscheinungsbild über die bestehenden
  Bausteine. Markup, Klassen und JavaScript sind unverändert; Aussehen ändern = diese Datei ändern.
- **Schrift:** Systemschrift (SF Pro auf dem iPhone, Roboto auf Android), Zahlen in SF Pro Rounded; große Titel.
- **Flächen:** Karten ohne Rahmen, Tiefe über Tonwerte (dunkel) bzw. weiße Karten auf grauem Grund (Papier, Sand).
- **Tab-Leiste:** schwebende Glasleiste, die Akzent-Kapsel gleitet hinter das aktive Symbol (iOS/Material 3).
- **Training:** Woche als Band mit runden Tagen, Kopf der Einheit als Karte mit Akzent-Schein,
  größere Satz-Felder (48 pt) und Haken (46 pt).
- **Listen:** farbige Symbol-Kacheln wie in den Systemeinstellungen; Sheets mit 28-pt-Ecken.
- **Schmale Geräte (≤ 360 pt):** Tab-Leiste und Titel passen sich an; geprüft bei 320, 390, 412 und 440 pt.

## 4.1.1 – 03.12.2026
Unabhängige Prüfung von 4.1.0 – bestätigte Fehler behoben, alle Funktionen unverändert:
- **Kalorien mit Tausenderpunkt:** Ein Tagesziel „2.500“ wurde als 3 kcal gespeichert, ein Schnell-Eintrag „1.200“
  als 1,2 kcal (die Vorschau zeigte 1.200). Beide lesen kcal jetzt wie überall sonst (`parseKcal`).
- **Zugeklappte Übung:** Die Satz-Zusammenfassung zeigte bei Kommagewichten („62,5“) „– × 8“.
- **Mahlzeiten-Vorlagen:** Vorlagen aus Schnell-Einträgen zeigten in der Liste die 100-fache Summe
  (z. B. 70.000 kcal); das Eintragen selbst war richtig.
- **Open Food Facts:** Produkte ohne Portionsgröße bekamen auch keine „Packung“ als Portion.
- **Recap:** Bestwerte einer inzwischen gelöschten Übung hießen nur „Übung“.
- Tests: ein fehlerhafter Prognose-Test korrigiert (prüft jetzt strenger); neue Tests für alle Punkte.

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
