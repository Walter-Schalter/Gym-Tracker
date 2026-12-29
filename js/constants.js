/* ==========================================================================
   01 · STAMMDATEN & KONSTANTEN
   Muskelgruppen, Standard-Wochenziele, Farbschemata, Changelog und Start-Plan.
   IDs und Namen sind identisch zur bisherigen Version – bestehende
   Datenbanken und Backups bleiben dadurch vollständig kompatibel.
   ========================================================================== */

export const APP_VERSION = '4.10.0';
export const APP_BUILD = '4.10.0-pulse';
export const BACKUP_APP_ID = 'IRONLOG_GYM_TRACKER';
export const BACKUP_VERSION = 10;

export const DAY_MS = 86400000;
export const MAX_TIMER_SEC = 12600; // 3,5 Stunden – schützt vor vergessenem Timer über Nacht

export const WEEKDAYS_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const MONTHS_SHORT = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];

export const SET_TYPES = ['normal', 'warmup', 'dropset'];
export const SET_TYPE_NAMES = { normal: 'Arbeitssatz', warmup: 'Aufwärmsatz', dropset: 'Dropsatz' };

export const SKIP_KINDS = ['skip', 'sick'];
export const SKIP_META = {
  skip: { label: 'Geskippt', short: 'Skip', iconName: 'skip', toast: 'Weak stay weak, skip halt du skinny bitch.' },
  sick: { label: 'Krank', short: 'Krank', iconName: 'sick', toast: 'Gute Besserung, komm schnell wieder.' }
};

export const CATEGORIES = [
  { id: 'Brust', name: 'Brust', defaultTarget: 6 },
  { id: 'Rücken', name: 'Rücken', defaultTarget: 8 },
  { id: 'Schultern', name: 'Schultern', defaultTarget: 12 },
  { id: 'Bizeps', name: 'Bizeps', defaultTarget: 8 },
  { id: 'Trizeps', name: 'Trizeps', defaultTarget: 8 },
  { id: 'Beine', name: 'Beine', defaultTarget: 10 },
  { id: 'Po', name: 'Po', defaultTarget: 4 },
  { id: 'Bauch', name: 'Bauch', defaultTarget: 4 },
  { id: 'Sonstiges', name: 'Sonstiges', defaultTarget: 4 }
];
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);
export const TARGET_CATEGORIES = CATEGORIES.filter((c) => c.id !== 'Sonstiges');
export const DEFAULT_VOLUME_TARGETS = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.defaultTarget]));

export const THEME_KEY = 'ironlog_theme';
export const THEMES = [
  { id: 'graphit', name: 'Graphit', note: 'Mint auf Schwarz', kind: 'dark' },
  { id: 'ozean', name: 'Ozean', note: 'Blau auf Nachtblau', kind: 'dark' },
  { id: 'violett', name: 'Violett', note: 'Flieder auf Pflaume', kind: 'dark' },
  { id: 'limette', name: 'Limette', note: 'Neongrün auf Schwarz', kind: 'dark' },
  { id: 'rot', name: 'Rot', note: 'Rot auf Schwarz', kind: 'dark' },
  { id: 'gelb', name: 'Gelb', note: 'Gelb auf Schwarz', kind: 'dark' },
  { id: 'orange', name: 'Orange', note: 'Orange auf Schwarz', kind: 'dark' },
  { id: 'papier', name: 'Papier', note: 'Hell mit Grün', kind: 'light' },
  { id: 'sand', name: 'Sand', note: 'Warm-hell mit Petrol', kind: 'light' }
];
export const themeById = (id) => THEMES.find((t) => t.id === id) || THEMES[0];

export const CHANGELOG = [
  {
    v: '4.10.0',
    date: '2026-12-29',
    items: [
      'Ziel ausrechnen: Unter Plan › Ernährung wählst du Abnehmen, Halten oder Zunehmen und das Tempo. Daraus entstehen Kalorien und Makros, auf Wunsch getrennt für Trainingstage und Ruhetage. Dein Eiweißziel bleibt, „Rückgängig“ stellt das alte Ziel wieder her.',
      'Suche mit Menge: „skyr 250“ oder „2 stück banane“ zeigt gleich die passenden Werte. Beim Antippen ist die Menge schon eingetragen.'
    ]
  },
  {
    v: '4.9.0',
    date: '2026-12-29',
    items: [
      'Kalender: „Offen“ sind nur noch verpasste geplante Trainings. Pausentage zählen von selbst, und was du an einem anderen Tag nachgeholt hast, gilt als erledigt.',
      'Kalorienziel: Pausentage bekommen das Ziel für Ruhetage, nicht mehr das für Trainingstage.',
      'Gewichtstrend: läuft der Waage nicht mehr hinterher. Zahl, Linie und Prognose kommen jetzt aus derselben Rechnung. Ein Ziel gilt als erreicht, sobald der Trend dort ist.',
      'Trainingsverbrauch: war zu hoch geschätzt und ist jetzt niedriger. Der Wert für Trainingstage sinkt dadurch, der für Ruhetage steigt etwas.',
      'Deine Einträge bleiben unverändert, nur die Auswertungen rechnen genauer.'
    ]
  },
  {
    v: '4.8.1',
    date: '2026-12-28',
    items: [
      'Zeit seit dem letzten Satz: läuft nur noch bei einer Übung und bleibt dort, auch wenn du Übungen verschiebst oder tauschst.'
    ]
  },
  {
    v: '4.8.0',
    date: '2026-12-28',
    items: [
      'Zeit seit dem letzten Satz: steht klein unter der Satznummer beim nächsten offenen Satz und bleibt nach dem Abhaken dort stehen. Kein Ton, kein Vibrieren, kein Hinweis – nach 20 Minuten verschwindet sie von selbst.'
    ]
  },
  {
    v: '4.7.2',
    date: '2026-12-27',
    items: [
      'Adresse in einem Hinweis und die Begrüßung beim ersten Start stimmen jetzt (dort stand noch „IRONLOG 2.0 – Das ist neu“).'
    ]
  },
  {
    v: '4.7.1',
    date: '2026-12-27',
    items: [
      'Korrektur bei Körpergewicht-Übungen: Alte Sätze (nur Zusatzgewicht) und neue Sätze mit Gesamtgewicht werden nicht mehr direkt verglichen – keine falschen PRs nach dem Einschalten, Wochenstand und Verlauf springen nicht mehr. Alte Werte siehst du im Verlauf als eigene Linie.',
      'Mehr Schutz für deine Daten: Ist der Ersatzspeicher beschädigt, wird er nicht mehr überschrieben – du bekommst stattdessen eine Meldung.'
    ]
  },
  {
    v: '4.7.0',
    date: '2026-12-24',
    items: [
      'Ernährung › Tracking – neuer „Import“ neben „Daily“: Nährwerte aus der Zwischenablage oder als Text einfügen, kurz prüfen, speichern. Erkennt Text mit Bezeichnungen (z. B. „Kalorien: 1250“) und die Kurzform „1250, 110, 45, 55, 8“ (Kalorien, Kohlenhydrate, Eiweiß, Fett, Ballaststoffe).',
      'Der Restbudget-Matcher wurde dafür entfernt.'
    ]
  },
  {
    v: '4.6.0',
    date: '2026-12-11',
    items: [
      'Körpergewicht automatisch mitrechnen (Klimmzüge, Dips, Push-Ups): Lässt sich an jeder Übung und jedem Gerät (auch nachträglich beim Bearbeiten) aktivieren – mit frei eintragbarem Prozent-Anteil (Standard 100 %), realistischem Kleidungs-Zuschlag (Standard 1,5 kg) und optionalem Gürtel (+1 kg).',
      'Alle 3 Werte im Training sichtbar: Im Satz trägst du nur noch das Zusatzgewicht (+ kg) ein; Basis, Zusatz und Gesamtgewicht stehen direkt darunter und zählen sauber für Volumen, Bestwerte & Wochenstand.'
    ]
  },
  {
    v: '4.5.1',
    date: '2026-12-11',
    items: [
      'Aufgeräumte Übersicht in allen Tabs: Detailkarten wie Wochenplan, Muskelgruppen-Volumen, Konsistenz & Symmetrie, Bestwerte, Geräte-Verlauf, Aktuelle Maße, Körper-Analyse (Figur & Heatmap), Tageswerte (Ernährung) sowie das Farbschema (Daten) starten jetzt eingeklappt mit kompakter Zusammenfassung und öffnen sich auf Antippen.',
      'Im Wochenstand lassen sich zusätzlich einzelne Trainingstage unter „Übungen im Vergleich“ auf- und zuklappen.'
    ]
  },
  {
    v: '4.5.0',
    date: '2026-12-11',
    items: [
      'Statistik › Fortschritt – neuer „Wochenstand“: Zeigt jederzeit den aktiven Wochenvergleich für Gewicht, Wiederholungen und Volumen (ohne e1RM) – umschaltbar zwischen Vorwoche, Ø 4 Wochen und jeder beliebigen Kalenderwoche (z. B. KW 16 vs. KW 50).',
      'Nachhol-Erkennung: Wenn eine geplante Einheit verschoben oder später in der Woche nachgeholt wird (z. B. Montag-Push am Mittwoch), wird sie automatisch als „nachgeholt“ erkannt und sauber mit ihrem regulären Vorgänger verglichen.',
      'Visueller Aufbau mit Wochen-Puls, Plan-Status, Muskelgruppen-Volumenbalken und aufklappbaren Übungsdetails.'
    ]
  },
  {
    v: '4.4.1',
    date: '2026-12-08',
    items: [
      'Geschätzter Tagesverbrauch deutlich genauer & ruhiger: Rechnet jetzt über die gesamte kumulative Kalorienbilanz statt anfälliger Tagessprünge und dämpft Ausreißer durch unterschiedliche Wiegezeiten automatisch.'
    ]
  },
  {
    v: '4.4.0',
    date: '2026-12-04',
    items: [
      'Ernährung – Daily-Menü (statt Vorlagen & Einzel-Creatine): Eigene Haken wie Creatine, Omega 3 oder Vitamin D mit freiem Rhythmus (täglich, alle X Tage oder bestimmte Wochentage) anlegen – fällige Termine laufen automatisch weiter und werden erst am jeweiligen Tag zum Abhaken freigegeben.',
      'Ernährung – Mahlzeiten-Serie: Kleine Flamme direkt neben dem Datum zeigt, wie viele Tage am Stück du bereits Mahlzeiten getrackt hast.',
      'Tab-Leiste: Wieder die ruhige, umschlossene Kapsel um Symbol und Beschriftung aus ironlog-test.'
    ]
  },
  {
    v: '4.3.0',
    date: '2026-12-04',
    items: [
      'Ernährung: Neuer Daily Creatine Haken direkt im Tagesstand – pro Tag unabhängig abhakbar und in der Übersicht sichtbar.',
      'Ruhigeres & farbenfroheres Design: Jedes Farbschema erhält eine abgestimmte Partnerfarbe, sanften Lichtschimmer, mehrfarbige Verläufe auf Ringen, Balken und Diagrammen sowie weichere Übergänge.'
    ]
  },
  {
    v: '4.2.3',
    date: '2026-12-04',
    items: [
      'Android: Nach Statistik › Verlauf und dann Ernährung wurde die Seite breiter als der Bildschirm und die Tab-Leiste rutschte aus dem Bild – behoben.',
      'Gewählte Chips (z. B. „Kalorien“ in der Ernährungs-Übersicht, vorgewählte Portion) waren fast unsichtbar – jetzt wieder gut lesbar.',
      'Farbige Hinweise (z. B. „Ungespeicherte Änderungen“) und die Symbole für Ausfall/Krank im Verlauf haben wieder ihre Farbe.',
      'Rot etwas heller, damit Schrift in Rot überall gut lesbar ist; Zahlen an den Muskel-Chips der Heatmap kräftiger.',
      'Fortschrittsring wächst mit großer Systemschrift mit; das Datum über dem Titel bricht nicht mehr mitten im Datum um.',
      'Samsung Internet: Unter Daten › Farbschema steht jetzt, wie du den erzwungenen Dunkelmodus ausschaltest (den kann eine Website nicht selbst abschalten).',
      'Tab-Leiste: die farbige Kapsel sitzt auf jedem Gerät genau hinter dem Symbol; Bereichs-Umschalter mit 44-pt-Tippfläche.'
    ]
  },
  {
    v: '4.2.2',
    date: '2026-12-04',
    items: [
      'Farbschema „Rot“ ist jetzt ein klares Rot – vorher war es auf vielen Handys kaum von „Orange“ zu unterscheiden.',
      'Training: Ohne Einstellungs-Notiz bleibt die Zeile unter dem Gerät jetzt ausgeblendet. Eine Notiz legst du über „…“ › „Einstellung notieren“ an – danach steht sie wie gewohnt unter dem Gerät.',
      'Android: Browser mit erzwungenem Dunkelmodus (z. B. Samsung Internet) färben IRONLOG nicht mehr selbst um – helle Schemata bleiben hell, Farben bleiben echt.'
    ]
  },
  {
    v: '4.2.1',
    date: '2026-12-04',
    items: [
      'Training: Im Fortschrittsring passt „von 11“ wieder ganz hinein (Ring etwas größer), und die Datumszeile über dem Titel steht in normaler Schreibweise, damit sie seltener umbricht.'
    ]
  },
  {
    v: '4.2.0',
    date: '2026-12-04',
    items: [
      'Neues Design „Pulse“: große Titel, ruhige Flächen ohne Rahmen, runde Zahlen-Schrift (SF Pro Rounded auf dem iPhone, Roboto auf Android) und eine schwebende Tab-Leiste mit Kapsel hinter dem aktiven Symbol.',
      'Training: die Woche als ruhiges Band mit runden Tagen, der Kopf der Einheit als Karte mit Akzent-Schein, größere Eingabefelder und Haken in den Sätzen.',
      'Listen wie in den Systemeinstellungen (farbige Symbol-Kacheln), helle Farbschemata mit grauem Grund und weißen Karten, Sheets mit runderen Ecken.',
      'Alle Funktionen, Daten und Farbschemata bleiben unverändert.'
    ]
  },
  {
    v: '4.1.1',
    date: '2026-12-03',
    items: [
      'Kalorien mit Tausenderpunkt („2.500“) werden als Tagesziel und im Schnell-Eintrag richtig gespeichert – vorher wurden daraus 3 bzw. 1,2 kcal.',
      'Zugeklappte Übungen zeigen Kommagewichte wie 62,5 korrekt statt „–“.',
      'Mahlzeiten-Vorlagen aus Schnell-Einträgen zeigen die richtige Summe (vorher 100-fach).',
      'Open Food Facts: „Packung“ wird auch angeboten, wenn das Produkt keine Portionsgröße hat. Recap: Bestwerte gelöschter Übungen tragen ihren Namen.'
    ]
  },
  {
    v: '4.1.0',
    date: '2026-12-02',
    items: [
      'Neue Umfänge im Check-in: Unterarm und Unterschenkel (Waden) – entspannt und angespannt, zusammen oder links/rechts getrennt. Die Figur zeichnet sie nach deinen Maßen und färbt sie als eigene Zonen ein.',
      'Bestwerte: werden auch bei Kommazahlen erkannt (z. B. 62,5 kg), „Gewichts-PR“ zeigt die tatsächliche Last, und dieselbe Leistung wird nur einmal gefeiert.',
      'Recap: auf dem iPhone über das Teilen-Menü („Bild sichern“), keine doppelten Exporte, neue Höchstlast erscheint auf der Karte.',
      'Korrekturen: Restbudget-Matcher und Mahlzeiten-Vorlagen tragen wieder ein, Zielgewicht-Richtungswechsel, Gewichtsprognose nach Wiegepausen, Scanner-Kamera geht immer aus, „Alles zurücksetzen“ löscht auch Vorlagen und Ziel.'
    ]
  },
  {
    v: '4.0.2',
    date: '2026-12-02',
    items: [
      'Quiet Luxury Redesign: echte OLED-Tiefe mit eloxierten 1px-Top-Light-Kanten über alle 9 Farbschemata.',
      'Präzisions-Typografie mit durchgehenden tabular-nums, ruhigere Übungskarten, veredelte Satz-Tabellen und harmonisierte Statistik- & Ernährungsansichten.',
      'Fließende Übergänge: gleitende Kapsel in der Tab-Leiste und allen Umschaltern, weich animierte Fortschrittsringe und federnde Bottom-Sheets mit Backdrop-Blur.'
    ]
  },
  {
    v: '4.0.1',
    date: '2026-12-02',
    items: [
      'Aufgeräumt: Scheibenrechner und Progressions-Hinweise („Nächstes Ziel“) entfernt – Live-PR-Erkennung, PR-Animation, Muskel-Heatmap, Konsistenz & Symmetrie, Workout-Recap und Ernährungs-Power-Ups bleiben unverändert.'
    ]
  },
  {
    v: '4.0.0',
    date: '2026-12-02',
    items: [
      'Unchained Overhaul: Modulare ES-Architektur, veredeltes OLED-Telemetrie-Design mit dynamischem Akzent-Glow und geschmeidigen Mikro-Animationen.',
      'Interaktive Muskel-Heatmap (Vorder- und Rückansicht) unter Statistik › Körper mit Wochen- und 4-Wochen-Volumen.',
      'Intelligente Progressions-Hinweise für deinen nächsten e1RM-Rekord und Live-PR-Effekte beim Abhaken neuer Bestleistungen.',
      'Integrierter Scheibenrechner (Plate Calculator) mit Hantel-Visualisierung direkt an kg-Übungen und unter Daten.',
      'Shareable Workout-Recap-Karten als hochauflösende PNG-Grafik nach jeder Trainingseinheit und im Verlauf.',
      'Konsistenz- & Symmetrie-Telemetrie (Push/Pull, Ober-/Unterkörper, 12-Wochen-Streak) sowie Mahlzeiten-Vorlagen und Restbudget-Makro-Matcher.'
    ]
  },
  { v: '3.5.1', date: '2026-12-02', items: ['Drei weitere Farbschemata: Rot, Gelb und Orange.'] },
  {
    v: '3.5.0',
    date: '2026-12-02',
    items: [
      'Farbschema wählbar unter Daten: Graphit, Ozean, Violett, Limette sowie die hellen Schemata Papier und Sand. Die ganze App stellt sich sofort um und merkt sich die Wahl auf diesem Gerät.'
    ]
  },
  {
    v: '3.4.0',
    date: '2026-12-02',
    items: [
      'Gewichtsziele: Zielgewicht und beliebig viele Zwischenziele unter Statistik › Körper – erreichte Etappen werden mit Datum abgehakt.',
      'Prognose: ungefähre Wochen und voraussichtliches Datum bis zum nächsten Zwischenziel und zum Zielgewicht, als Spanne und mit Fortschrittsbalken.',
      'Die Kachel „Gewicht“ zeigt das nächste Ziel, den Restabstand und die ungefähre Restzeit. Antippen öffnet alle Ziele.',
      'Ziele werden im Backup mitgesichert.'
    ]
  },
  { v: '3.3.2', date: '2026-12-02', items: ['Barcode-Scanner liest auch leicht unscharfe Strichcodes und nutzt Autofokus und Zoom, wo das Gerät es erlaubt.'] },
  { v: '3.3.1', date: '2026-12-02', items: ['Titel in der Kopfleiste auf dem iPhone wieder scharf.'] },
  {
    v: '3.3.0',
    date: '2026-12-02',
    items: [
      'Speichern-Knopf in langen Formularen bleibt sichtbar, auch auf kleinen iPhones.',
      'Größere Tippflächen, keine abgeschnittenen Beschriftungen mehr, bessere Lesbarkeit.'
    ]
  },
  {
    v: '3.2.0',
    date: '2026-12-01',
    items: [
      'Unabhängige Prüfung für iPhone und Samsung/Android mit zahlreichen Korrekturen.',
      'Barcode-Erkennung funktioniert ohne Internet. Samsung-Health-Import genauer.',
      'Geschätzter Verbrauch springt bei seltenem Wiegen nicht mehr.'
    ]
  },
  { v: '3.1.0', date: '2026-12-01', items: ['Neues Design für alle Ansichten.'] }
];

export const INITIAL_EXERCISES = [
  { id: 'ex_shoulder_press', name: 'Schulterdrücken Maschine', category: 'Schultern' },
  { id: 'ex_lat_raise', name: 'Seitheben Kabel (oder Maschine)', category: 'Schultern' },
  { id: 'ex_oh_triceps', name: 'Overhead Trizeps Extensions', category: 'Trizeps' },
  { id: 'ex_triceps_pushdown', name: 'Trizeps Pushdowns', category: 'Trizeps' },
  { id: 'ex_chest_press', name: 'Brustpresse', category: 'Brust' },
  { id: 'ex_lat_pulldown', name: 'Latzug', category: 'Rücken' },
  { id: 'ex_chest_row', name: 'Brustgestütztes Rudern', category: 'Rücken' },
  { id: 'ex_rev_pec_deck', name: 'Reverse Pec Deck', category: 'Schultern' },
  { id: 'ex_preacher_curls', name: 'Preacher Curls', category: 'Bizeps' },
  { id: 'ex_hammer_curls', name: 'Hammer Curls', category: 'Bizeps' },
  { id: 'ex_seated_leg_curl', name: 'Beinbeuger sitzend', category: 'Beine' },
  { id: 'ex_squat_legpress', name: 'Squats (oder Beinpresse)', category: 'Beine' },
  { id: 'ex_rdl', name: 'Romanian Deadlift', category: 'Beine' },
  { id: 'ex_leg_extension', name: 'Beinstrecker', category: 'Beine' },
  { id: 'ex_adductor', name: 'Adduktoren-Maschine', category: 'Beine' },
  { id: 'ex_abductor', name: 'Abduktoren-Maschine', category: 'Po' },
  { id: 'ex_calf_raise', name: 'Wadenheben', category: 'Beine' },
  { id: 'ex_facepulls', name: 'Facepulls am Kabel', category: 'Schultern' },
  { id: 'ex_single_triceps_pushdown', name: 'Single-Arm Trizeps Pushdowns', category: 'Trizeps' },
  { id: 'ex_incline_hammer_curls', name: 'Incline Hammer Curls', category: 'Bizeps' }
];

export const INITIAL_MACHINES = [
  { id: 'm_sp_1', exerciseId: 'ex_shoulder_press', name: 'Gym80 Schulterpresse (Pin)', setupNote: 'Sitz auf 4, Griff eng', unit: 'pin' },
  { id: 'm_sp_2', exerciseId: 'ex_shoulder_press', name: 'Hammer Strength Plate-Loaded', setupNote: 'Sitz auf 3', unit: 'kg' },
  { id: 'm_lr_1', exerciseId: 'ex_lat_raise', name: 'Kabelturm A (1:2 Übersetzung)', setupNote: 'Rolle auf Hüfthöhe', unit: 'pin' },
  { id: 'm_lr_2', exerciseId: 'ex_lat_raise', name: 'Seitheben Maschine', setupNote: 'Sitz 5', unit: 'pin' },
  { id: 'm_oht_1', exerciseId: 'ex_oh_triceps', name: 'Kabelturm A (Seil über Kopf)', setupNote: 'Rolle unten', unit: 'pin' },
  { id: 'm_tp_1', exerciseId: 'ex_triceps_pushdown', name: 'Kabelturm A (V-Griff / Stange)', setupNote: 'Rolle ganz oben', unit: 'pin' },
  { id: 'm_cp_1', exerciseId: 'ex_chest_press', name: 'Brustpresse Sitzend (Pin)', setupNote: 'Sitz 4, Rückenpolster 2', unit: 'pin' },
  { id: 'm_cp_2', exerciseId: 'ex_chest_press', name: 'Plate-Loaded Brustpresse', setupNote: 'Sitz 3', unit: 'kg' },
  { id: 'm_lp_1', exerciseId: 'ex_lat_pulldown', name: 'Latzug - Turm A (schwer)', setupNote: 'Beinpolster 3, weiter Mag-Grip', unit: 'pin' },
  { id: 'm_lp_2', exerciseId: 'ex_lat_pulldown', name: 'Latzug - Gym80', setupNote: 'Sitz 4', unit: 'pin' },
  { id: 'm_cr_1', exerciseId: 'ex_chest_row', name: 'T-Bar / Chest Supported Row (Plate)', setupNote: 'Brustpolster 3, Fußraste hoch', unit: 'kg' },
  { id: 'm_cr_2', exerciseId: 'ex_chest_row', name: 'Rudermaschine (Pin)', setupNote: 'Sitz 4, Brustpolster 2', unit: 'pin' },
  { id: 'm_rpd_1', exerciseId: 'ex_rev_pec_deck', name: 'Pec Deck Maschine (Reverse)', setupNote: 'Sitz 5, Arme auf Raste 1', unit: 'pin' },
  { id: 'm_pc_1', exerciseId: 'ex_preacher_curls', name: 'Preacher Curl Maschine', setupNote: 'Sitz 3', unit: 'pin' },
  { id: 'm_pc_2', exerciseId: 'ex_preacher_curls', name: 'Scott-Bank + SZ-Stange', setupNote: 'Polster auf 4', unit: 'kg' },
  { id: 'm_hc_1', exerciseId: 'ex_hammer_curls', name: 'Kurzhanteln (Stehend/Sitzend)', setupNote: 'Bank 80°', unit: 'kg' },
  { id: 'm_slc_1', exerciseId: 'ex_seated_leg_curl', name: 'Beinbeuger Sitzend (Gym80)', setupNote: 'Rücken 4, Rolle 3, Oberschenkelpolster fest', unit: 'pin' },
  { id: 'm_sq_1', exerciseId: 'ex_squat_legpress', name: '45° Beinpresse (Plate-Loaded)', setupNote: 'Rückenlehne Stufe 2', unit: 'kg' },
  { id: 'm_sq_2', exerciseId: 'ex_squat_legpress', name: 'Hackenschmidt / Pendulum Squat', setupNote: 'Schulterpolster Standard', unit: 'kg' },
  { id: 'm_sq_3', exerciseId: 'ex_squat_legpress', name: 'Langhantel Rack (Frei)', setupNote: 'Safety Pins auf 8', unit: 'kg' },
  { id: 'm_rdl_1', exerciseId: 'ex_rdl', name: 'Langhantel (Olympia 20kg)', setupNote: 'Zughilfen ab WS 1', unit: 'kg' },
  { id: 'm_le_1', exerciseId: 'ex_leg_extension', name: 'Beinstrecker Maschine', setupNote: 'Rücken 3, Schienbeinrolle 4', unit: 'pin' },
  { id: 'm_add_1', exerciseId: 'ex_adductor', name: 'Adduktoren Maschine', setupNote: 'Startweite maximal, Rücken 2', unit: 'pin' },
  { id: 'm_abd_1', exerciseId: 'ex_abductor', name: 'Abduktoren Maschine', setupNote: 'Startweite 1', unit: 'pin' },
  { id: 'm_cr_calf_1', exerciseId: 'ex_calf_raise', name: 'Wadenheben Stehend / Beinpresse', setupNote: 'Schulterpolster 5', unit: 'kg' },
  { id: 'm_fp_1', exerciseId: 'ex_facepulls', name: 'Kabelturm A (langes Seil)', setupNote: 'Rolle auf Brusthöhe', unit: 'pin' },
  { id: 'm_satp_1', exerciseId: 'ex_single_triceps_pushdown', name: 'Kabelturm A (Einhand-Schlaufe)', setupNote: 'Rolle ganz oben', unit: 'pin' },
  { id: 'm_ihc_1', exerciseId: 'ex_incline_hammer_curls', name: 'Schrägbank + Kurzhanteln', setupNote: 'Schrägbank Raste 4 (ca. 60°)', unit: 'kg' }
];

export const INITIAL_SPLITS = [
  {
    id: 'day_mon_push',
    order: 1,
    name: 'Montag – Push',
    isRest: false,
    items: [
      { exerciseId: 'ex_shoulder_press', labelOverride: 'Schulterdrücken Maschine', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_sp_1' },
      { exerciseId: 'ex_lat_raise', labelOverride: 'Seitheben Kabel', targetSets: 3, targetRepRange: '2–3 WS', defaultMachineId: 'm_lr_1' },
      { exerciseId: 'ex_oh_triceps', labelOverride: 'Overhead Trizeps Extensions', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_oht_1' },
      { exerciseId: 'ex_triceps_pushdown', labelOverride: 'Trizeps Pushdowns', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_tp_1' },
      { exerciseId: 'ex_chest_press', labelOverride: 'Brustpresse', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_cp_1' }
    ]
  },
  {
    id: 'day_tue_pull',
    order: 2,
    name: 'Dienstag – Pull',
    isRest: false,
    items: [
      { exerciseId: 'ex_lat_pulldown', labelOverride: 'Latzug', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_lp_1' },
      { exerciseId: 'ex_chest_row', labelOverride: 'Brustgestütztes Rudern', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_cr_1' },
      { exerciseId: 'ex_rev_pec_deck', labelOverride: 'Reverse Pec Deck', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_rpd_1' },
      { exerciseId: 'ex_preacher_curls', labelOverride: 'Preacher Curls', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_pc_1' },
      { exerciseId: 'ex_hammer_curls', labelOverride: 'Hammer Curls', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_hc_1' }
    ]
  },
  { id: 'day_wed_rest', order: 3, name: 'Mittwoch – Pause', isRest: true, items: [] },
  {
    id: 'day_thu_legs',
    order: 4,
    name: 'Donnerstag – Beine',
    isRest: false,
    items: [
      { exerciseId: 'ex_seated_leg_curl', labelOverride: 'Beinbeuger sitzend', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_slc_1' },
      { exerciseId: 'ex_squat_legpress', labelOverride: 'Squats (oder Beinpresse)', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_sq_1' },
      { exerciseId: 'ex_rdl', labelOverride: 'Romanian Deadlift', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_rdl_1' },
      { exerciseId: 'ex_leg_extension', labelOverride: 'Beinstrecker', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_le_1' },
      { exerciseId: 'ex_adductor', labelOverride: 'Adduktoren-Maschine', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_add_1' },
      { exerciseId: 'ex_abductor', labelOverride: 'Abduktoren-Maschine', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_abd_1' },
      { exerciseId: 'ex_calf_raise', labelOverride: 'Wadenheben', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_cr_calf_1' }
    ]
  },
  {
    id: 'day_fri_shoulders_arms',
    order: 5,
    name: 'Freitag – Schultern & Arme',
    isRest: false,
    items: [
      { exerciseId: 'ex_shoulder_press', labelOverride: 'Schulterdrücken Maschine', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_sp_1' },
      { exerciseId: 'ex_lat_raise', labelOverride: 'Seitheben Kabel (oder Maschine)', targetSets: 3, targetRepRange: '2–3 WS', defaultMachineId: 'm_lr_1' },
      { exerciseId: 'ex_facepulls', labelOverride: 'Facepulls am Kabel', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_fp_1' },
      { exerciseId: 'ex_oh_triceps', labelOverride: 'Overhead Trizeps Extensions', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_oht_1' },
      { exerciseId: 'ex_single_triceps_pushdown', labelOverride: 'Single-Arm Trizeps Pushdowns', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_satp_1' },
      { exerciseId: 'ex_preacher_curls', labelOverride: 'Preacher Curls', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_pc_1' },
      { exerciseId: 'ex_incline_hammer_curls', labelOverride: 'Incline Hammer Curls', targetSets: 2, targetRepRange: '2 WS', defaultMachineId: 'm_ihc_1' }
    ]
  },
  { id: 'day_weekend_rest', order: 6, name: 'Samstag & Sonntag – Pause', isRest: true, items: [] }
];
