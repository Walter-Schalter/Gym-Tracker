/**
 * IRONLOG – Browser-Tests (echter Chrome über Playwright). Prüfen das Zusammenspiel von Oberfläche,
 * Morphing, Fokus und Speicher – also Dinge, die die Logik-Tests ohne Browser nicht sehen.
 *
 * Start:  npm run test:e2e
 * Voraussetzung: `npm i --no-save playwright` und `npx playwright install chromium`
 * (lokal alternativ CHROME_PATH=/pfad/zu/chrome setzen). Ein kleiner Webserver wird automatisch gestartet.
 */
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.json': 'application/json' };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = join(root, path === '/' ? 'index.html' : path);
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
  } catch (_) { res.writeHead(404).end('nicht gefunden'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--no-sandbox']
});

const results = [];
/** Heute kann laut Standardplan ein Pausentag sein (Mi, Sa, So) – dann für den Test einen Trainingstag wählen. */
async function trainingDay(p) {
  await p.waitForTimeout(200);
  if (await p.locator('.set-row input[data-field="weight"]').count()) return;
  await p.locator('#view-workout [data-act="pick-split"]', { hasText: 'Push' }).first().click();
  await p.waitForTimeout(400);
  if (!(await p.locator('.set-row input[data-field="weight"]').count())) { await p.locator('#view-workout [data-act="toggle-entry"]').first().click(); await p.waitForTimeout(350); }
}

async function check(name, fn, ctxOptions = {}) {
  // Einzelne Tests gezielt starten: E2E_ONLY="Gewichtsziele" npm run test:e2e
  if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block', ...ctxOptions });
  if (ctxOptions.initScript) await ctx.addInitScript(ctxOptions.initScript);
  // Open Food Facts nie wirklich anfragen
  await ctx.route(/openfoodfacts\.org/, (r) => r.fulfill({ status: 404, body: '{}' }));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await fn(page, ctx);
    assert.deepEqual(errors, [], 'keine Skriptfehler');
    results.push([true, name]);
  } catch (err) {
    results.push([false, name, err.message.split('\n')[0]]);
    if (process.env.E2E_ONLY) console.error(err.stack);
    try { await page.screenshot({ path: join(tmpdir(), `ironlog-e2e-fehler-${results.length}.png`) }); } catch (_) { /* egal */ }
  } finally {
    await ctx.close();
  }
}

const top = (p) => p.locator('#sheet-root .layer.is-open').last();
async function open(p) {
  await p.goto(BASE);
  await p.waitForSelector('html.is-ready');
  await p.waitForTimeout(400);
}
async function closeChangelog(p) {
  const btn = p.locator('#sheet-root .layer.is-open [data-act="layer-close"]');
  for (let i = 0; i < 10 && !(await btn.count()); i++) await p.waitForTimeout(150);
  if (await btn.count()) { await btn.last().click(); await p.waitForTimeout(300); }
}
async function putMeta(p, entries) {
  await p.evaluate((list) => new Promise((res, rej) => {
    const rq = indexedDB.open('GymProgressDB', 1);
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction(['meta'], 'readwrite');
      for (const [key, value] of list) tx.objectStore('meta').put({ key, value });
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = rej;
    };
    rq.onerror = rej;
  }), entries);
}

await check('App startet ohne Fehler, alle Tabs lassen sich öffnen', async (p) => {
  await open(p);
  await closeChangelog(p);
  for (const tab of ['workout', 'stats', 'nutrition', 'plan', 'data']) {
    await p.click(`.tab[data-tab="${tab}"]`);
    await p.waitForTimeout(150);
  }
  await p.click('.tab[data-tab="stats"]');
  for (const v of ['overview', 'progress', 'body', 'history']) { await p.click(`[data-act="stats-tab"][data-v="${v}"]`); await p.waitForTimeout(120); }
});

await check('Start-Meldung „IRONLOG 2.0“ erscheint genau einmal', async (p) => {
  await open(p);
  await p.waitForTimeout(600);
  assert.equal(await top(p).locator('text=IRONLOG 2.0').count(), 1);
  await closeChangelog(p);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(1200);
  assert.equal(await p.locator('#sheet-root .layer.is-open').count(), 0);
});

await check('Mengen-Sheet: Tippen bei vorgewählter Portion behält Fokus und alle Ziffern', async (p) => {
  await open(p);
  await putMeta(p, [
    ['seenChangelogV2', true],
    ['nutriFoods', [{ id: 'f1', name: 'Skyr', per100: { kcal: 60, protein: 11 }, portions: [{ id: 'p1', label: 'Becher', grams: 450 }] }]]
  ]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="nutrition"]');
  await p.click('[data-act="nutri-add"]'); await p.waitForTimeout(300);
  await p.click('[data-n="pick"]'); await p.waitForTimeout(300);
  await p.keyboard.type('150'); await p.waitForTimeout(200);
  assert.equal(await p.evaluate(() => document.activeElement && document.activeElement.id), 'namount-g');
  assert.equal(await p.inputValue('#namount-g'), '150');
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  assert.equal(await p.locator('.nrow').count(), 1);
  assert.match(await p.locator('.nrow-sub').first().innerText(), /150 g/);
});

await check('Gespeicherte Einheit bearbeiten: erste Eingabe zerstört die Karten nicht', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  await p.locator('.set-row input[data-field="weight"]').first().fill('40');
  await p.locator('.set-row input[data-field="reps"]').first().fill('10');
  await p.waitForTimeout(300);
  await p.click('[data-act="finish"]'); await p.waitForTimeout(400);
  const choice = top(p).locator('[data-choice="all"]');
  if (await choice.count()) { await choice.click(); await p.waitForTimeout(400); }
  // Speichern, Scrollen und Neuzeichnen nach dem Abschließen erst ausklingen lassen
  await p.waitForTimeout(900);
  // Genau dieses Feld beobachten (nicht neu suchen): es muss die ganze Zeit im Dokument bleiben
  const reps = await p.locator('.set-row input[data-field="reps"]').first().elementHandle();
  await reps.click(); await reps.press('End'); await p.keyboard.press('Backspace');
  await p.waitForTimeout(400);                                   // Neuzeichnen nach der ersten Änderung abwarten
  await p.keyboard.press('Backspace'); await p.keyboard.type('1');
  await p.waitForTimeout(400);
  await p.keyboard.type('2'); await p.waitForTimeout(400);
  assert.equal(await reps.evaluate((el) => el.isConnected), true, 'Eingabefeld bleibt erhalten');
  assert.equal(await reps.evaluate((el) => el === document.activeElement), true, 'Fokus bleibt im Feld');
  assert.equal(await reps.inputValue(), '12');
});

await check('Leerer Trainingstag: Skip wird gespeichert und im Kalender markiert', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="workout"]');
  const btn = p.locator('[data-act="finish"]');
  if (!/ohne Sätze/.test(await btn.innerText())) {
    // Heute ist laut Plan Pausentag → einen Trainingstag-Chip wählen
    await p.locator('[data-act="pick-split"]').first().click(); await p.waitForTimeout(300);
  }
  await p.click('[data-act="finish"]'); await p.waitForTimeout(300);
  const skip = top(p).locator('[data-choice="skip"]');
  if (await skip.count()) {
    await skip.click(); await p.waitForTimeout(400);
    await p.click('.tab[data-tab="stats"]');
    await p.click('[data-act="stats-tab"][data-v="overview"]'); await p.waitForTimeout(200);
    assert.equal(await p.locator('.cal-day.is-skip').count(), 1);
  }
});

await check('Netto-Analyse: Enter im Grammfeld speichert nicht ungewollt', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['nutriFoods', [{ id: 'f1', name: 'Reis', per100: { kcal: 350 } }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="nutrition"]');
  await p.click('[data-act="nutri-add"]'); await p.waitForTimeout(250);
  await top(p).locator('[data-n="net"]').click(); await p.waitForTimeout(250);
  await top(p).locator('#nn-name').fill('Chili');
  await top(p).locator('[data-n="add"]').click(); await p.waitForTimeout(250);
  await top(p).locator('[data-n="pick"]').first().click(); await p.waitForTimeout(250);
  await top(p).locator('[data-n-input="grams"]').last().fill('500');
  await top(p).locator('[data-n-input="grams"]').last().press('Enter'); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('#nn-name').count(), 1, 'Netto-Analyse bleibt offen');
});

await check('Netto-Analyse: Entwurf bleibt nach Schließen erhalten und lässt sich verwerfen', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['nutriFoods', [{ id: 'f1', name: 'Reis', per100: { kcal: 350 } }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="nutrition"]');
  await p.click('[data-act="nutri-add"]'); await p.waitForTimeout(250);
  await top(p).locator('[data-n="net"]').click(); await p.waitForTimeout(250);
  await top(p).locator('#nn-name').fill('Chili');
  await top(p).locator('[data-n="add"]').click(); await p.waitForTimeout(250);
  await top(p).locator('[data-n="pick"]').first().click(); await p.waitForTimeout(250);
  await top(p).locator('[data-n-input="grams"]').last().fill('480');
  await p.waitForTimeout(700);
  // Ohne Speichern schließen und App neu laden
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(400);
  await p.click('.tab[data-tab="nutrition"]');
  await p.click('[data-act="nutri-add"]'); await p.waitForTimeout(250);
  await top(p).locator('[data-n="net"]').click(); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('#nn-name').inputValue(), 'Chili');
  assert.equal(await top(p).locator('[data-n-input="grams"]').last().inputValue(), '480');
  assert.equal(await top(p).locator('[data-n="discard-draft"]').count(), 1);
  await top(p).locator('[data-n="discard-draft"]').click(); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('#nn-name').inputValue(), '');
  assert.equal(await top(p).locator('[data-n-input="grams"]').count(), 0);
});

await check('Backup-Export meldet keinen Erfolg, bevor er bestätigt ist', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="data"]');
  await p.click('[data-act="backup-export"]'); await p.waitForTimeout(300);
  await top(p).locator('[data-bk="download"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('.toast').count(), 0);
  assert.equal(await top(p).locator('[data-bk="dl-yes"]').count(), 1);
});

const WEBVIEW_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';

await check('Android-App mit Brücke: Backup wird über die App gespeichert', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="data"]');
  await p.click('[data-act="backup-export"]'); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('[data-bk="download"]').count(), 0, 'kein Download-Knopf in der App');
  await top(p).locator('[data-bk="native"]').click(); await p.waitForTimeout(500);
  const saved = await p.evaluate(() => window.__savedByApp);
  assert.ok(saved && saved.name.startsWith('ironlog-backup-') && JSON.parse(saved.content).app);
  assert.match(await top(p).locator('.notice--ok').innerText(), /Gesichert/);
}, {
  userAgent: WEBVIEW_UA,
  initScript: () => {
    window.IronlogNative = { saveFile(name, mime, content) { window.__savedByApp = { name, content }; setTimeout(() => window.__ironlogNativeSaved(true, name), 50); } };
  }
});

await check('Android-App ohne Brücke: ehrlicher Hinweis, Kopieren als Hauptweg', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="data"]');
  await p.click('[data-act="backup-export"]'); await p.waitForTimeout(300);
  assert.match(await top(p).locator('.notice').first().innerText(), /ohne Speicher-Brücke/);
  assert.equal(await top(p).locator('[data-bk="download"]').count(), 0);
  assert.match(await top(p).locator('[data-bk="copy"]').getAttribute('class'), /btn--primary/);
}, { userAgent: WEBVIEW_UA });

await check('Großes Backup in der Android-App: Kopieren in Teilen, Zusammensetzen lädt wieder', async (p, ctx) => {
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(p);
  const entries = Array.from({ length: 1400 }, (_, i) => ({ id: `n${i}`, date: '2026-11-20', time: '12:00', name: `Testgericht Nummer ${i} mit etwas längerem Namen`, grams: 100, quick: true, per100: { kcal: 500, protein: 30, carbs: 50, fat: 20, fiber: 5 } }));
  await putMeta(p, [['seenChangelogV2', true], ['nutriLog', entries]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="data"]');
  await p.click('[data-act="backup-export"]'); await p.waitForTimeout(300);
  const partsBtn = top(p).locator('[data-bk="parts"]');
  assert.equal(await partsBtn.count(), 1, 'Teile-Knopf vorhanden');
  await partsBtn.click(); await p.waitForTimeout(200);
  const n = await top(p).locator('[data-bk="part"]').count();
  assert.ok(n >= 2);
  let joined = '';
  for (let i = 0; i < n; i++) {
    await top(p).locator(`[data-bk="part"][data-i="${i}"]`).click(); await p.waitForTimeout(150);
    joined += (i ? '\n\n' : '') + await p.evaluate(() => navigator.clipboard.readText());
  }
  // Kopieren allein zählt noch nicht als Sicherung – erst nach der Bestätigung „Ja, eingefügt“
  assert.match(await top(p).locator('.bk-confirm').innerText(), /Alle \d+ Teile kopiert – noch nicht gesichert/);
  assert.equal(await top(p).locator('.notice--ok').count(), 0, 'vor der Bestätigung noch kein „Gesichert“');
  await top(p).locator('[data-bk="copy-yes"]').click(); await p.waitForTimeout(200);
  assert.match(await top(p).locator('.notice--ok').innerText(), /Gesichert/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(300);
  await p.click('[data-act="backup-paste"]'); await p.waitForTimeout(300);
  await top(p).locator('textarea').fill(joined);
  await top(p).locator('button[type=submit]').click(); await p.waitForTimeout(600);
  assert.match(await top(p).locator('.confirm-list, [data-choice]').first().innerText(), /\S/, 'Backup wurde erkannt');
}, { userAgent: WEBVIEW_UA });

await check('Körperprofil: Größe & Geschlecht bleiben gespeichert, Verbrauch erscheint', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['bodyWeights', [{ id: 'w1', date: '2026-01-01', kg: 80 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  await p.locator('[data-act="stats-tab"][data-v="body"]').click(); await p.waitForTimeout(300);
  await p.locator('[data-change="body-height"]').fill('180');
  await p.locator('[data-change="body-height"]').blur(); await p.waitForTimeout(250);
  await p.locator('[data-change="body-sex"]').selectOption('m'); await p.waitForTimeout(400);
  assert.match(await p.locator('.btdee').innerText(), /Training[\s\S]*Ruhe/);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(400);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  await p.locator('[data-act="stats-tab"][data-v="body"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('[data-change="body-height"]').inputValue(), '180');
  assert.equal(await p.locator('[data-change="body-sex"]').inputValue(), 'm');
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT, fullPage: false });
  await p.waitForSelector('.bfig .bfig-stroke path');
  assert.equal(await p.locator('#bh-list').count(), 0);                       // Check-ins eingeklappt
  await p.locator('[data-act="body-list-toggle"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('#bh-list').count(), 1);
  await p.locator('[data-act="body-legend-toggle"]').click(); await p.waitForTimeout(300);
  assert.match(await p.locator('.bleg-body').textContent(), /Überdurchschnittlich Muskel[\s\S]*Hoher Fettanteil/);
  await p.waitForTimeout(400); assert.match(await p.locator('.bfig').first().textContent(), /Gewicht[\s\S]*80/);
});

await check('Design 3: Fortschritts-Ringe, ⓘ-Erklärung auf Wunsch, Plan mit Wochentags-Marken', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(300);
  assert.equal(await p.locator('.week-ring .ring').count(), 1);
  const info = p.locator('[data-act="info-note"][data-id="cal"]');
  assert.equal(await info.getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('.info-note-text').count(), 0);
  await info.click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('[data-act="info-note"][data-id="cal"]').getAttribute('aria-expanded'), 'true');
  assert.match(await p.locator('.info-note-text').first().textContent(), /Tippe auf einen Tag/);
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(300);
  assert.equal(await p.locator('.nmeter .ring').count(), 2);
  await p.click('.tab[data-tab="plan"]'); await p.waitForTimeout(300);
  assert.ok(await p.locator('.wd-badge').count() >= 5);
  assert.match(await p.locator('.plan-day .row-title').first().textContent(), /Push/);
});

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

await check('iPhone: kein Eingabefeld unter 16 px (sonst zoomt Safari beim Antippen)', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['nutriFoods', [{ id: 'f1', name: 'Skyr', per100: { kcal: 60, protein: 11 }, portions: [{ id: 'p1', label: 'Becher', grams: 450 }] }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  const small = () => p.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
    .filter((el) => !['checkbox', 'radio', 'file', 'range', 'hidden', 'button', 'submit'].includes(el.type) && el.getClientRects().length)
    .map((el) => [parseFloat(getComputedStyle(el).fontSize), el.className || el.name || el.type])
    .filter(([px]) => px < 16).map(([px, name]) => `${name}: ${px}px`));
  const seen = [];
  const collect = async (where) => { for (const s of await small()) seen.push(`${where} → ${s}`); };
  const closeTop = async () => { await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(250); };
  for (const tab of ['workout', 'stats', 'nutrition', 'plan', 'data']) {
    await p.click(`.tab[data-tab="${tab}"]`); await p.waitForTimeout(200);
    await collect(tab);
  }
  // Körper: Profil-Felder und Check-in
  await p.click('.tab[data-tab="stats"]'); await p.click('[data-act="stats-tab"][data-v="body"]'); await p.waitForTimeout(250);
  await collect('Statistik › Körper');
  await p.locator('[data-act="body-checkin"]').first().click(); await p.waitForTimeout(300);
  await collect('Check-in');
  await closeTop();
  // Ernährung: Eintragen (Suche), Schnell-Eintrag, Ziele
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(200);
  await p.locator('[data-act="nutri-add"]').first().click(); await p.waitForTimeout(300);
  await collect('Eintragen');
  await top(p).locator('[data-n="pick"]', { hasText: 'Skyr' }).first().click(); await p.waitForTimeout(300);
  await collect('Menge');
  await closeTop();
  if (await p.locator('#sheet-root .layer.is-open').count()) await closeTop();
  for (const v of ['overview', 'track']) {
    const tabBtn = p.locator(`.seg-btn[data-act="nutri-tab"][data-v="${v}"]`).first();
    if (await tabBtn.count()) { await tabBtn.click(); await p.waitForTimeout(200); await collect(`Ernährung › ${v}`); }
  }
  // Training: Geräteauswahl und Satzfelder
  await p.click('.tab[data-tab="workout"]'); await p.waitForTimeout(200);
  const entry = p.locator('[data-act="toggle-entry"]').first();
  if (await entry.count()) { await entry.click(); await p.waitForTimeout(300); await collect('Übung offen'); }
  assert.deepEqual(seen, []);
});

await check('iPhone im Safari-Tab: Hinweis auf 7-Tage-Löschung, lässt sich wegklicken und bleibt weg', async (p) => {
  await open(p);
  // Der Hinweis erscheint erst, wenn es etwas zu verlieren gibt
  await putMeta(p, [['seenChangelogV2', true], ['nutriLog', [{ id: 'n1', date: '2026-11-20', time: '12:00', name: 'Testgericht', grams: 100, quick: true, per100: { kcal: 500, protein: 30, carbs: 50, fat: 20, fiber: 5 } }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(400);
  const hint = p.locator('.ios-hint');
  assert.equal(await hint.count(), 1, 'Hinweis erscheint');
  assert.match(await hint.innerText(), /Home-Bildschirm/);
  // passt in die Breite: nichts ragt über den Bildschirm hinaus
  const box = await hint.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `Hinweis innerhalb des Bildschirms (${Math.round(box.x)}–${Math.round(box.x + box.width)})`);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'kein seitliches Scrollen');
  await hint.locator('[data-act="ios-hint-dismiss"]').click(); await p.waitForTimeout(250);
  assert.equal(await p.locator('.ios-hint').count(), 0);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(500);
  assert.equal(await p.locator('.ios-hint').count(), 0, 'bleibt nach Neuladen weg');
  // Datei-Auswahl ohne Typ-Filter – iOS graut sonst .json/.csv aus der Dateien-App aus
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(200);
  assert.equal(await p.locator('input[type=file][data-change="backup-file"]').getAttribute('accept'), null);
}, { userAgent: IPHONE_UA, hasTouch: true, isMobile: true });

await check('Android/Desktop: kein iPhone-Hinweis, Datei-Auswahl mit Typ-Filter', async (p) => {
  await open(p);
  await closeChangelog(p);
  assert.equal(await p.locator('.ios-hint').count(), 0);
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(200);
  assert.match(await p.locator('input[type=file][data-change="backup-file"]').getAttribute('accept'), /\.json/);
});

await check('Offenes Sheet: Kopfleiste bleibt oben, Hintergrund scrollt nicht mit', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(300);
  await p.evaluate(() => window.scrollTo(0, 500)); await p.waitForTimeout(150);
  const before = await p.evaluate(() => ({ y: window.scrollY, bar: document.getElementById('appbar').getBoundingClientRect().top }));
  assert.ok(before.y > 100, 'Seite ist gescrollt');
  assert.ok(Math.abs(before.bar) < 1, `Kopfleiste klebt oben (${before.bar})`);
  // Knopf weiter unten auf der Seite: Statistik › Körper → „Neuer Check-in“ (so, dass kein automatisches Scrollen mehr nötig ist)
  await p.click('[data-act="stats-tab"][data-v="body"]'); await p.waitForTimeout(300);
  await p.evaluate(() => { document.body.style.minHeight = '2400px'; window.scrollTo(0, 200); });
  await p.waitForTimeout(200);
  const y0 = await p.evaluate(() => window.scrollY);
  assert.ok(y0 >= 150, `Seite ist vor dem Öffnen gescrollt (${y0})`);
  await p.locator('[data-act="body-checkin"]').first().click(); await p.waitForTimeout(400);
  const open1 = await p.evaluate(() => ({ y: window.scrollY, bar: document.getElementById('appbar').getBoundingClientRect().top, locked: document.documentElement.classList.contains('is-locked') }));
  assert.equal(open1.locked, true);
  assert.equal(open1.y, y0, 'Scrollposition bleibt beim Öffnen');
  assert.ok(Math.abs(open1.bar) < 1, `Kopfleiste bleibt bei offenem Sheet oben (${open1.bar})`);
  await p.mouse.move(195, 120); await p.mouse.wheel(0, 400); await p.waitForTimeout(250);
  assert.equal(await p.evaluate(() => window.scrollY), y0, 'Hintergrund scrollt hinter dem Sheet nicht');
});

await check('Kleines iPhone (375 × 667): nichts abgeschnitten, Tippflächen ≥ 44 pt, Hauptknopf im Sheet immer sichtbar', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['nutriFoods', [{ id: 'f1', name: 'Skyr', per100: { kcal: 60, protein: 11 } }]], ['bodyWeights', [{ id: 'w1', date: '2026-11-20', kg: 98.9 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  const cut = (sel) => p.evaluate((s) => [...document.querySelectorAll(s)].filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()), sel);
  /** Echte Tippfläche (inkl. vergrößernder ::after-Flächen): Wie weit reicht der Treffer um die Mitte? */
  const hitSize = (sel) => p.evaluate((s) => { const el = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length); if (!el) throw new Error(`nicht gefunden: ${s}`); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); const cx = r.left + r.width / 2; const cy = r.top + r.height / 2;
    const hit = (x, y) => { const t = document.elementFromPoint(x, y); return Boolean(t && (t === el || el.contains(t))); };
    const ext = (dx, dy) => { let i = 0; while (i < 24 && hit(cx + dx * (i + 1), cy + dy * (i + 1))) i++; return i; };
    return [ext(-1, 0) + ext(1, 0) + 1, ext(0, -1) + ext(0, 1) + 1]; }, sel);
  const atLeast44 = async (sel, what) => { const [w, h] = await hitSize(sel); assert.ok(w >= 44 && h >= 44, `${what}: Tippfläche ${w} × ${h}`); };

  // Statistik: vier Bereiche passen ohne „…“, Schalter und Kalendertage sind groß genug
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  assert.equal(await p.locator('.seg-btn[data-act="stats-tab"]').count(), 4);
  assert.deepEqual(await cut('.seg-btn[data-act="stats-tab"]'), [], 'Bereichs-Schalter ohne abgeschnittene Beschriftung');
  await atLeast44('.seg-btn[data-act="stats-tab"]', 'Bereichs-Schalter');
  await atLeast44('#view-stats .cal-day', 'Kalendertag');

  // Ernährung › Eintragen: alle vier Werkzeuge lesbar
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(200);
  await p.locator('[data-act="nutri-add"]').first().click(); await p.waitForTimeout(350);
  assert.ok(await top(p).locator('.pick-tool span').count() >= 3, 'Werkzeugleiste vorhanden');
  assert.deepEqual(await cut('#sheet-root .layer.is-open .pick-tool span'), [], 'Werkzeugleiste ohne „…“');
  // Menge: Chips groß genug, „Eintragen“ sichtbar
  await top(p).locator('[data-n="pick"]', { hasText: 'Skyr' }).first().click(); await p.waitForTimeout(400);
  await atLeast44('#sheet-root .layer.is-open [data-n="grams-chip"]', 'Mengen-Chip');
  const visible = () => p.evaluate(() => { const L = [...document.querySelectorAll('#sheet-root .layer.is-open')].pop(); const b = L.querySelector('form > button[type="submit"]'); const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { bottom: Math.round(r.bottom), ih: innerHeight, onTop: t === b || b.contains(t) }; });
  let v = await visible();
  assert.ok(v.bottom <= v.ih && v.onTop, `„Eintragen“ sichtbar und antippbar (${v.bottom} von ${v.ih})`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300); await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // Check-in mit allen Maßen ist länger als der Bildschirm – der Knopf haftet unten, die Fehlermeldung steht direkt darüber
  await p.click('.tab[data-tab="stats"]'); await p.click('[data-act="stats-tab"][data-v="body"]'); await p.waitForTimeout(250);
  await p.locator('[data-act="body-checkin"]').first().click(); await p.waitForTimeout(350);
  await top(p).locator('[data-n="measures"]').click(); await p.waitForTimeout(300);
  const scroll = await p.evaluate(() => { const b = [...document.querySelectorAll('#sheet-root .layer.is-open')].pop().querySelector('.panel-body'); return b.scrollHeight - b.clientHeight; });
  assert.ok(scroll > 100, `Formular ist länger als der Bildschirm (${scroll})`);
  v = await visible();
  assert.ok(v.bottom <= v.ih && v.onTop, `„Check-in speichern“ ohne Scrollen sichtbar (${v.bottom} von ${v.ih})`);
  await top(p).locator('form > button[type="submit"]').click(); await p.waitForTimeout(250);
  const err = await p.evaluate(() => { const L = [...document.querySelectorAll('#sheet-root .layer.is-open')].pop(); const e = L.querySelector('.form-error'); const b = L.querySelector('form > button[type="submit"]'); const r = e.getBoundingClientRect(); return { hidden: e.hidden, top: r.top, bottom: r.bottom, btnTop: b.getBoundingClientRect().top, bodyTop: L.querySelector('.panel-body').getBoundingClientRect().top }; });
  assert.equal(err.hidden, false);
  assert.ok(err.top >= err.bodyTop && err.bottom <= err.btnTop + 1, `Fehlermeldung sichtbar über dem Knopf (${Math.round(err.top)}–${Math.round(err.bottom)}, Knopf ab ${Math.round(err.btnTop)})`);
  // am Ende der Liste liegt der Knopf an seinem normalen Platz und verdeckt nichts
  await p.evaluate(() => { const b = [...document.querySelectorAll('#sheet-root .layer.is-open')].pop().querySelector('.panel-body'); b.scrollTop = b.scrollHeight; }); await p.waitForTimeout(150);
  const last = await p.evaluate(() => { const L = [...document.querySelectorAll('#sheet-root .layer.is-open')].pop(); const inputs = [...L.querySelectorAll('input')].filter((i) => i.getClientRects().length); const r = inputs[inputs.length - 1].getBoundingClientRect(); return { inputBottom: r.bottom, btnTop: L.querySelector('form > button[type="submit"]').getBoundingClientRect().top }; });
  assert.ok(last.inputBottom <= last.btnTop, 'letztes Feld liegt über dem Knopf');
}, { viewport: { width: 375, height: 667 }, hasTouch: true });

await check('Gewichtsziele: Ziel und Zwischenziel anlegen, Prognose in Kachel und Ansicht, bleibt nach Neuladen und Backup', async (p) => {
  await open(p);
  // 21 Check-ins über 40 Tage, gleichmäßig −0,07 kg/Tag (≈ −0,5 kg/Woche), Datum relativ zu heute
  const weights = await p.evaluate(() => {
    const iso = (d) => { const t = new Date(Date.now() - d * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
    const out = [];
    for (let d = 40; d >= 0; d -= 2) out.push({ id: `w${d}`, date: iso(d), kg: Math.round((92.4 - (40 - d) * 0.07) * 10) / 10 });
    return out;
  });
  await putMeta(p, [['seenChangelogV2', true], ['bodyWeights', weights]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  const toBody = async () => { await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(200); await p.locator('[data-act="stats-tab"][data-v="body"]').click(); await p.waitForTimeout(300); };
  const fillKg = async (kg) => { await top(p).locator('input[name="kg"]').fill(kg); await top(p).locator('button[type=submit]').click(); await p.waitForTimeout(350); };
  await toBody();
  const tile = p.locator('[data-act="weight-goals"]');
  assert.match(await tile.innerText(), /Ziel festlegen/);

  // Zielgewicht festlegen
  await tile.click(); await p.waitForTimeout(350);
  await top(p).locator('[data-n="target"]').click(); await p.waitForTimeout(350);
  assert.equal(await top(p).locator('input[name="kg"]').getAttribute('inputmode'), 'decimal');
  await fillKg('82');
  let sheet = await top(p).innerText();
  assert.match(sheet, /Start[\s\S]*89,6 kg[\s\S]*Ziel[\s\S]*82 kg/, 'Start = aktuelles Gewicht');
  assert.match(sheet, /Trend: −0,49 kg\/Woche/);
  assert.match(sheet, /Zielgewicht\s+82 kg\s+noch 7,6 kg\s+ca\. \d+–\d+ Wochen/, 'Prognose als Spanne');
  assert.match(sheet, /(Anfang|Mitte|Ende) \S+ 20\d\d/, 'voraussichtliches Datum');

  // Zwischenziel: außerhalb wird abgelehnt, gültiges erscheint als nächstes Ziel
  await top(p).locator('[data-n="add"]').click(); await p.waitForTimeout(350);
  await fillKg('95');
  assert.match(await top(p).locator('.form-error').innerText(), /zwischen Start \(89,6 kg\) und Ziel \(82 kg\)/);
  await fillKg('88');
  sheet = await top(p).innerText();
  assert.match(sheet, /Nächstes Zwischenziel\s+88 kg\s+noch 1,6 kg\s+ca\. \d+(–\d+)? Wochen/);
  assert.equal(await top(p).locator('.wg-row').count(), 2);
  assert.equal(await top(p).locator('.wg-tick').count(), 1, 'Marke im Fortschrittsbalken');
  // Quelle unter dem Info-Symbol
  await top(p).locator('[data-n="info"]').click(); await p.waitForTimeout(200);
  assert.match(await top(p).locator('.wg-info').innerText(), /Hall KD et al\.[\s\S]*Lancet 2011[\s\S]*Hacker’s Diet/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(300);

  // Kachel: nächstes Zwischenziel, Restabstand, ungefähre Restzeit
  let txt = (await tile.innerText()).replace(/\s+/g, ' ');
  assert.match(txt, /88 kg noch 1,6 kg ca\. \d+(–\d+)? Wochen/);
  // passt auch auf ein schmales iPhone
  assert.equal(await p.evaluate(() => { const t = document.querySelector('[data-act="weight-goals"]'); return [...t.querySelectorAll('.tgoal > span')].every((s) => s.getBoundingClientRect().right <= t.getBoundingClientRect().right + 1); }), true, 'Kachel-Text ragt nicht hinaus');

  // bleibt nach Neuladen; ein neuer Check-in unter 88 kg hakt das Zwischenziel mit Datum ab
  const today = await p.evaluate(() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; });
  await putMeta(p, [['bodyWeights', [...weights.filter((w) => w.date !== today), { id: 'now', date: today, kg: 87.8 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await toBody();
  txt = (await tile.innerText()).replace(/\s+/g, ' ');
  assert.match(txt, /82 kg noch 5,8 kg/, 'nächstes Ziel ist jetzt das Zielgewicht');
  await tile.click(); await p.waitForTimeout(350);
  assert.match(await top(p).locator('.wg-row.is-done').innerText(), /88 kg\s+erreicht am \d\d\.\d\d\.20\d\d/);

  // Zwischenziel bearbeiten und löschen
  await top(p).locator('.wg-row[data-n="ms"]').click(); await p.waitForTimeout(350);
  await fillKg('86');
  assert.match(await top(p).locator('.wg-row[data-n="ms"]').innerText(), /86 kg\s+noch 1,8 kg/);
  await top(p).locator('.wg-row[data-n="ms"]').click(); await p.waitForTimeout(350);
  await top(p).locator('[data-form-extra="delete"]').click(); await p.waitForTimeout(350);
  assert.equal(await top(p).locator('.wg-row[data-n="ms"]').count(), 0);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(300);

  // Backup wiederherstellen: Ziele kommen mit
  const backup = JSON.stringify({ app: 'IRONLOG_GYM_TRACKER', version: 10, exportedAt: new Date().toISOString(), data: {
    exercises: [{ id: 'e1', name: 'Bankdrücken', muscle: 'Brust' }], machines: [{ id: 'm1', exerciseId: 'e1', name: 'Bank', unit: 'kg' }],
    splits: [{ id: 'sp1', order: 1, name: 'Push', items: [] }], sessions: [], drafts: {}, volumeTargets: {},
    nutrition: { foods: [], entries: [], goals: [], weights, weightGoals: { target: { kg: 80, setAt: weights[0].date, startKg: 92.4, startDate: weights[0].date }, milestones: [{ id: 'a', kg: 90 }, { id: 'b', kg: 85 }] } } } });
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(200);
  await p.click('[data-act="backup-paste"]'); await p.waitForTimeout(300);
  await top(p).locator('textarea').fill(backup);
  await top(p).locator('button[type=submit]').click(); await p.waitForTimeout(600);
  await top(p).locator('[data-choice="replace"]').click(); await p.waitForTimeout(400);     // alles ersetzen (nicht nur Ernährung hinzufügen)
  await top(p).locator('[data-confirm="yes"]').click(); await p.waitForTimeout(900);
  await toBody();
  txt = (await p.locator('[data-act="weight-goals"]').innerText()).replace(/\s+/g, ' ');
  assert.match(txt, /85 kg noch 4,6 kg/, 'Ziele aus dem Backup: 90 kg ist erreicht, 85 kg das nächste');
  assert.deepEqual(await p.evaluate(() => new Promise((res) => { const rq = indexedDB.open('GymProgressDB', 1); rq.onsuccess = () => { const g = rq.result.transaction(['meta']).objectStore('meta').get('weightGoals'); g.onsuccess = () => res(g.result.value.milestones.map((m) => m.kg)); }; })), [90, 85]);
}, { viewport: { width: 375, height: 667 }, hasTouch: true });

await check('Farbschema: Auswahl unter Daten stellt die App um, bleibt nach Neuladen, Kontraste stimmen in jedem Schema', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(250);
  const opts = p.locator('.theme-opt');
  assert.equal(await opts.count(), 9);
  assert.equal(await p.locator('.theme-opt[aria-checked="true"]').getAttribute('data-id'), 'graphit', 'Standard ist Graphit');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Auswahl passt in die Breite');

  /** Gemessene Farben der laufenden App: Text/Grund, Knopf, Sekundärtext auf Karte. */
  const measure = () => p.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const hex = (name) => cs.getPropertyValue(name).trim();
    const lum = (h) => { const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    const ratio = (a, b) => { const x = lum(hex(a)); const y = lum(hex(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    return {
      theme: document.documentElement.getAttribute('data-theme'), kind: document.documentElement.getAttribute('data-kind'),
      bodyBg: getComputedStyle(document.body).backgroundColor, bg: hex('--bg'), accent: hex('--accent'),
      metaColor: document.querySelector('meta[name="theme-color"]').content, metaScheme: document.querySelector('meta[name="color-scheme"]').content,
      text: ratio('--ink', '--bg'), card2: ratio('--ink-2', '--surface-2'), muted: ratio('--ink-3', '--surface'), accentText: ratio('--accent', '--surface'),
      button: ratio('--on-accent', '--accent'), danger: ratio('--danger', '--surface'), warn: ratio('--warn', '--surface')
    };
  });
  const accents = new Set();
  for (const [id, kind] of [['ozean', 'dark'], ['violett', 'dark'], ['limette', 'dark'], ['rot', 'dark'], ['gelb', 'dark'], ['orange', 'dark'], ['papier', 'light'], ['sand', 'light'], ['graphit', 'dark']]) {
    await p.locator(`.theme-opt[data-id="${id}"]`).click(); await p.waitForTimeout(250);
    const m = await measure();
    assert.equal(m.theme, id === 'graphit' ? null : id, `${id}: Attribut am <html>`);
    assert.equal(m.kind, kind === 'light' ? 'light' : null, `${id}: hell/dunkel`);
    assert.equal(m.metaColor, m.bg, `${id}: Farbe der Browserleiste = Grundfarbe`);
    assert.equal(m.metaScheme, kind, `${id}: native Bedienelemente ${kind}`);
    assert.equal(await p.locator('.theme-opt[aria-checked="true"]').getAttribute('data-id'), id);
    assert.equal(await p.evaluate(() => localStorage.getItem('ironlog_theme')), id);
    for (const [what, min] of [['text', 7], ['card2', 4.5], ['muted', 4.5], ['accentText', 4.5], ['button', 4.5], ['danger', 4.5], ['warn', 4.5]]) {
      assert.ok(m[what] >= min, `${id}: Kontrast ${what} ${m[what].toFixed(2)} ≥ ${min}`);
    }
    accents.add(m.accent);
    const sem = await p.evaluate(() => { const cs = getComputedStyle(document.documentElement); return ['--accent', '--warn', '--danger'].map((n) => cs.getPropertyValue(n).trim()); });
    assert.equal(new Set(sem).size, 3, `${id}: Akzent, Warnung und Fehler haben verschiedene Farben`);
  }
  assert.equal(accents.size, 9, 'jedes Schema hat eine eigene Akzentfarbe');

  // Helles Schema: bleibt nach dem Neuladen – und zwar schon, bevor die App startet (kein dunkles Aufblitzen)
  await p.locator('.theme-opt[data-id="papier"]').click(); await p.waitForTimeout(200);
  await p.goto(BASE, { waitUntil: 'commit' });
  await p.waitForFunction(() => document.body !== null);
  assert.equal(await p.evaluate(() => document.documentElement.getAttribute('data-theme')), 'papier', 'Schema steht vor dem App-Start');
  await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  let m = await measure();
  assert.equal(m.theme, 'papier');
  assert.equal(m.bodyBg, 'rgb(255, 255, 255)');
  assert.equal(m.metaColor, '#ffffff');
  // die App selbst ist umgestellt: Karten hell, Schrift dunkel
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  const card = await p.evaluate(() => { const c = document.querySelector('#view-stats .card'); const s = getComputedStyle(c); return [s.backgroundColor, s.color]; });
  assert.deepEqual(card, ['rgb(244, 245, 247)', 'rgb(20, 23, 28)']);
  // unbekannter gespeicherter Wert → Standard
  await p.evaluate(() => localStorage.setItem('ironlog_theme', 'gibtsnicht'));
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  m = await measure();
  assert.equal(m.theme, null);
  assert.equal(m.bodyBg, 'rgb(0, 0, 0)');
}, { viewport: { width: 375, height: 667 }, hasTouch: true });

/** EAN-13 als schwarz-weißes Bild (Daten-URL) – für den Scanner-Test mit Datei-Kamera. */
function ean13Modules(code) {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  const PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const d = [...code].map(Number);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (PAR[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return `${bits}101`;
}

{
  // Scanner von der Kamera bis zum erkannten Code – mit der mitgelieferten ZXing-Bibliothek (ohne Netz, ohne BarcodeDetector).
  // So liest das iPhone immer und ein Samsung-Gerät, wenn die eingebaute Erkennung fehlt.
  const name = 'Barcode-Scanner: mitgelieferte Erkennung liest einen EAN-13 von der Kamera';
  const CODE = '4006381333931';
  let cam = null;
  try {
    const helper = await browser.newPage();
    const jpegB64 = await helper.evaluate((bits) => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      const mod = 8; const x0 = Math.round((c.width - bits.length * mod) / 2);
      g.fillStyle = '#000';
      [...bits].forEach((b, i) => { if (b === '1') g.fillRect(x0 + i * mod, 160, mod, 400); });
      return c.toDataURL('image/jpeg', 0.95).split(',')[1];
    }, ean13Modules(CODE));
    await helper.close();
    const frame = Buffer.from(jpegB64, 'base64');
    const file = join(tmpdir(), `ironlog-ean-${process.pid}.mjpeg`);
    await writeFile(file, Buffer.concat(Array.from({ length: 10 }, () => frame)));
    cam = await chromium.launch({
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
      args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`]
    });
    const ctx = await cam.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block', permissions: ['camera'] });
    const requests = [];
    await ctx.route(/openfoodfacts\.org/, (r) => r.fulfill({ status: 404, body: '{}' }));
    const p = await ctx.newPage();
    p.on('request', (r) => requests.push(r.url()));
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await open(p);
    await closeChangelog(p);
    assert.equal(await p.evaluate(() => 'BarcodeDetector' in window), false, 'Testlauf ohne eingebaute Erkennung');
    await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(200);
    await p.locator('[data-act="nutri-scan"]').first().click();
    // Nach dem Treffer schließt der Scanner; da Open Food Facts „nicht gefunden“ meldet, öffnet sich „Neues Lebensmittel“ mit dem Code
    await p.waitForFunction((code) => [...document.querySelectorAll('#sheet-root .layer.is-open input')].some((i) => i.value === code), CODE, { timeout: 20000 });
    assert.ok(requests.some((u) => u.endsWith('vendor/zxing-browser.min.js')), 'Bibliothek kommt aus dem eigenen Ordner');
    assert.deepEqual(requests.filter((u) => !u.startsWith(BASE) && !/openfoodfacts\.org/.test(u) && !u.startsWith('data:') && !u.startsWith('blob:')), [], 'keine fremden Server (kein CDN)');
    assert.deepEqual(errors, [], 'keine Skriptfehler');
    results.push([true, name]);
  } catch (err) {
    results.push([false, name, err.message.split('\n')[0]]);
    if (process.env.E2E_ONLY) console.error(err.stack);
  } finally {
    if (cam) await cam.close();
  }
}

await check('IRONLOG 4.0: Muskel-Heatmap, Scheibenrechner, Recap-Studio, Vorlagen & Matcher', async (p) => {
  await open(p);
  await putMeta(p, [
    ['seenChangelogV2', true],
    ['nutriFoods', [
      { id: 'f1', name: 'Magerquark', per100: { kcal: 67, protein: 12, carbs: 4, fat: 0.3 } },
      { id: 'f2', name: 'Haferflocken', per100: { kcal: 370, protein: 13.5, carbs: 58, fat: 7 } }
    ]],
    ['nutriGoals', [{ from: '2026-01-01', kcal: 2400, protein: 160 }]],
    ['bodyWeights', [{ id: 'w1', date: '2026-11-20', kg: 82.0 }]]
  ]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);

  // 1) Training: Satz abhaken -> Einheit abschließen -> Recap-Studio öffnen
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  await p.locator('.set-row input[data-field="weight"]').first().fill('80');
  await p.locator('.set-row input[data-field="reps"]').first().fill('8');
  await p.locator('.set-check').first().click(); await p.waitForTimeout(250);
  await p.click('[data-act="finish"]'); await p.waitForTimeout(350);
  const choice = top(p).locator('[data-choice="all"]');
  if (await choice.count()) { await choice.click(); await p.waitForTimeout(400); }
  await p.locator('[data-act="open-recap"]').click(); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('#recap-canvas').count(), 1);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(250);

  // 2) Statistik -> Übersicht (Konsistenz & Symmetrie) -> Muskel-Heatmap
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  assert.match(await p.locator('#telem-title').innerText(), /Konsistenz & Symmetrie/);
  await p.locator('[data-act="goto-heatmap"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('.hm-svg').count(), 2);
  await p.locator('.hm-chip[data-muscle="Rücken"]').click(); await p.waitForTimeout(200);
  assert.match(await p.locator('.hm-detail-head h3').innerText(), /Rücken/);

  // 3) Ernährung: Vorlagen & Restbudget-Matcher
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(250);
  await p.locator('[data-act="nutri-matcher"]').click(); await p.waitForTimeout(300);
  assert.ok(await top(p).locator('.matcher-card').count() >= 1);
  await top(p).locator('[data-match-idx="0"]').click(); await p.waitForTimeout(300);
  assert.ok(await p.locator('.nrow').count() >= 1);

  // 4) Daten: Scheibenrechner
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(200);
  await p.locator('[data-act="plate-calc"]').click(); await p.waitForTimeout(250);
  assert.equal(await top(p).locator('.barbell-svg').count(), 1);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

await browser.close();
server.close();

let failed = 0;
for (const [ok, name, msg] of results) {
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n    ${msg}`}`);
  if (!ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} Browser-Tests bestanden`);
process.exit(failed ? 1 : 0);
