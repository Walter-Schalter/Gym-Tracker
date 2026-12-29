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

await check('Willkommens-Meldung erscheint genau einmal', async (p) => {
  await open(p);
  await p.waitForTimeout(600);
  assert.equal(await top(p).locator('text=Willkommen bei IRONLOG').count(), 1);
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

await check('Zeit seit dem letzten Satz: laufendes Training bleibt, nichts verschiebt sich', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  const card = p.locator('.ex-card:not(.is-collapsed)').first();
  const id = await card.getAttribute('id');
  const row = (j) => p.locator(`#${id} [data-set="${j}"]`);
  await p.click(`#${id} [data-act="add-set"]`); await p.waitForTimeout(400);
  for (const j of [0, 1, 2]) { await row(j).locator('[data-field="weight"]').first().fill('40'); await row(j).locator('[data-field="reps"]').first().fill('10'); }
  await p.waitForTimeout(400);
  assert.equal(await p.locator('.set-since').count(), 0, 'vor dem ersten Haken keine Zeit');
  const height = await row(1).evaluate((el) => el.offsetHeight);
  await row(0).locator('.set-check').click(); await p.waitForTimeout(1500);
  assert.match(await row(1).locator('.set-since').innerText(), /^0:0[1-3]$/);
  assert.equal(await row(1).evaluate((el) => el.offsetHeight), height, 'Zeile bleibt gleich hoch');
  // Neustart mitten im Training: Haken, Trainings-Timer und Satzzeit bleiben
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(600);
  assert.equal(await row(0).evaluate((el) => el.classList.contains('is-done')), true, 'Haken bleibt');
  assert.equal(await p.locator('.workout-timer.is-running').count(), 1, 'Trainings-Timer läuft weiter');
  assert.match(await row(1).locator('.set-since').innerText(), /^0:\d\d$/);
  await row(1).locator('.set-check').click(); await p.waitForTimeout(300);
  const frozen = await row(1).locator('.set-since').innerText();
  await p.waitForTimeout(1400);
  assert.equal(await row(1).locator('.set-since').innerText(), frozen, 'bleibt nach dem Abhaken stehen');
  assert.match(await row(2).locator('.set-since').innerText(), /^0:0[1-3]$/);
  if (process.env.SHOT) await p.locator(`#${id}`).screenshot({ path: process.env.SHOT });
});

await check('Satzzeit beim Verschieben: bleibt bei ihrer Übung', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  const ids = () => p.locator('.ex-card').evaluateAll((l) => l.map((e) => e.id));
  const live = () => p.locator('[data-since-set]').evaluateAll((l) => l.map((e) => e.closest('.ex-card').id));
  const move = async (id, dir) => {
    await p.click(`#${id} [data-act="entry-menu"]`); await p.waitForTimeout(350);
    await top(p).locator(`[data-value="${dir}"]`).click(); await p.waitForTimeout(500);
  };
  const tick = async (id, j) => {
    const row = p.locator(`#${id} [data-set="${j}"]`);
    await row.locator('[data-field="weight"]').first().fill('40'); await row.locator('[data-field="reps"]').first().fill('10');
    await row.locator('.set-check').click(); await p.waitForTimeout(600);
  };
  const [a, b, c] = await ids();
  const sets = await p.locator(`#${a} [data-set]`).count();
  await tick(a, 0);
  assert.deepEqual(await live(), [a], 'nur bei der angefangenen Übung');
  await move(a, 'down');
  assert.deepEqual((await ids()).slice(0, 2), [b, a]);
  assert.deepEqual(await live(), [a], 'angefangene Übung nimmt ihre Zeit mit');
  await move(a, 'up');
  for (let j = 1; j < sets; j++) await tick(a, j);
  assert.deepEqual(await live(), [b], 'Übung fertig: Zeit bei der nächsten');
  await move(b, 'down');
  assert.deepEqual((await ids()).slice(0, 3), [a, c, b]);
  assert.deepEqual(await live(), [b], 'springt nicht auf eine andere Übung');
  await p.waitForTimeout(600);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(600);
  assert.deepEqual(await live(), [b], 'auch nach einem Neustart');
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
  assert.equal(await p.locator('.bfig').count(), 0);
  await p.locator('[data-act="fold-card"][data-fold="body-viz"]').click(); await p.waitForTimeout(250);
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
  assert.match(await top(p).locator('.wg-info').innerText(), /Hall KD et al\.[\s\S]*Lancet 2011/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(300);

  // Kachel: nächstes Zwischenziel, Restabstand, ungefähre Restzeit
  let txt = (await tile.innerText()).replace(/\s+/g, ' ');
  assert.match(txt, /88 kg noch 1,6 kg ca\. \d+(–\d+)? Wochen/);
  // passt auch auf ein schmales iPhone
  assert.equal(await p.evaluate(() => { const t = document.querySelector('[data-act="weight-goals"]'); return [...t.querySelectorAll('.tgoal > span')].every((s) => s.getBoundingClientRect().right <= t.getBoundingClientRect().right + 1); }), true, 'Kachel-Text ragt nicht hinaus');

  // bleibt nach Neuladen; eine einzelne Wiegung unter 88 kg hakt das Zwischenziel noch nicht ab (kann Wasser sein) …
  const today = await p.evaluate(() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; });
  await putMeta(p, [['bodyWeights', [...weights.filter((w) => w.date !== today), { id: 'now', date: today, kg: 87.8 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await toBody();
  assert.doesNotMatch((await tile.innerText()).replace(/\s+/g, ' '), /noch 0 kg|82 kg/, 'Zwischenziel bleibt das nächste');
  await tile.click(); await p.waitForTimeout(350);
  assert.equal(await top(p).locator('.wg-row.is-done').count(), 0);
  assert.match(await top(p).locator('.wg-row[data-n="ms"]').innerText(), /zum ersten Mal gewogen, erreicht, sobald der Trend dort ist/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(300);

  // … erst wenn auch der Trend dort ist, mit Datum
  await putMeta(p, [['bodyWeights', weights.map((w) => ({ ...w, kg: Math.round((w.kg - 1.8) * 10) / 10 }))]]);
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

for (const [w, h] of [[320, 640], [390, 844], [1024, 768]]) {
  await check(`Tab-Leiste ${w}×${h}: Akzent-Kapsel sitzt bei jedem Tab mittig hinter dem Symbol`, async (p) => {
    await open(p); await closeChangelog(p);
    for (const tab of ['workout', 'stats', 'nutrition', 'plan', 'data']) {
      await p.click(`.tab[data-tab="${tab}"]`); await p.waitForTimeout(450);
      const off = await p.evaluate(() => {
        const bar = document.querySelector('.tabbar'); const a = getComputedStyle(bar, '::after'); const br = bar.getBoundingClientRect();
        const cap = br.left + parseFloat(getComputedStyle(bar).borderLeftWidth) + parseFloat(a.left) + new DOMMatrix(a.transform).m41 + parseFloat(a.width) / 2;
        const ico = document.querySelector('.tab.is-active .tab-ico').getBoundingClientRect();
        return cap - (ico.left + ico.width / 2);
      });
      assert.ok(Math.abs(off) <= 0.5, `${tab}: Versatz ${off.toFixed(1)} px`);
    }
  }, { viewport: { width: w, height: h } });
}

/** Kontrast im gerenderten DOM: Textfarbe (mit Deckkraft) gegen die tatsächlich darunterliegenden Flächen. */
function domContrast(scopeSel) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
  const parse = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
  const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const pageBg = parse(getComputedStyle(document.body).backgroundColor);
  const bad = [];
  for (const el of document.querySelectorAll(`${scopeSel} *`)) {
    if (el.closest('svg, canvas, [hidden], [aria-hidden="true"], :disabled, [aria-disabled="true"]')) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden') continue;
    const layers = []; let op = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor); op *= parseFloat(getComputedStyle(n).opacity);
      if (c[3] > 0 && layers.every((l) => l[3] < 0.999)) layers.push(c);
    }
    let bg = pageBg; for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    const col = parse(cs.color); const fg = over([col[0], col[1], col[2], col[3] * op], bg);
    const fs = parseFloat(cs.fontSize), fw = parseInt(cs.fontWeight, 10);
    const need = fs >= 24 || (fs >= 18.66 && fw >= 700) ? 3 : 4.5;
    const rt = ratio(fg, bg);
    if (rt < need) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} „${el.textContent.trim().slice(0, 24)}“ ${rt.toFixed(2)}:1`);
  }
  return bad;
}

await check('Kontrast im gerenderten DOM: alle Bereiche in allen 9 Farbschemata (Text ≥ 4,5 : 1, groß ≥ 3 : 1)', async (p) => {
  await open(p); await closeChangelog(p);
  await seedLastWeek(p);
  // ein Ernährungseintrag, damit Übersicht samt Metrik-Chips (gewählter Chip) gezeichnet wird
  await putMeta(p, [['nutriFoods', [{ id: 'f1', name: 'Magerquark', per100: { kcal: 67, protein: 12, carbs: 4, fat: 0.3 } }]], ['nutriGoals', [{ from: '2026-01-01', kcal: 2400, protein: 160 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(300);
  await p.click('[data-act="nutri-paste"]'); await p.waitForTimeout(300);
  await top(p).locator('#np-text').fill('Quark: 134, 8, 24, 1, 0');
  await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(400);
  await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(300);
  for (let i = 0; i < 4 && await p.locator('#sheet-root .layer.is-open').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(250); }
  await p.click('.tab[data-tab="workout"]'); await p.waitForTimeout(250);
  await trainingDay(p);
  const w = p.locator('.set-row input[data-field="weight"]').first(); await w.fill('40');
  await p.locator('.set-row input[data-field="reps"]').first().fill('8');
  await p.locator('.set-row .set-check').first().click(); await p.waitForTimeout(300);
  const themes = ['graphit', 'ozean', 'violett', 'limette', 'rot', 'gelb', 'orange', 'papier', 'sand'];
  const fails = [];
  for (const t of themes) {
    await p.evaluate((id) => { localStorage.setItem('ironlog_theme', id); }, t);
    await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(350); await closeChangelog(p);
    const spots = [['workout'], ['stats', 'overview'], ['stats', 'progress'], ['stats', 'body'], ['stats', 'history'], ['nutrition', 'track'], ['nutrition', 'overview'], ['plan'], ['data']];
    for (const [tab, sub] of spots) {
      await p.click(`.tab[data-tab="${tab}"]`); await p.waitForTimeout(250);
      if (sub) { const b = p.locator(`[data-act="${tab === 'stats' ? 'stats-tab' : 'nutri-tab'}"][data-v="${sub}"]`).first(); if (await b.count()) { await b.click(); await p.waitForTimeout(350); } }
      await p.waitForTimeout(250);
      if (tab === 'nutrition' && sub === 'overview') assert.equal(await p.locator('.nmetric .chip.is-selected').count(), 1, 'Metrik-Chips da');
      for (const f of await p.evaluate(domContrast, `#view-${tab === 'workout' ? 'workout' : tab}`)) fails.push(`${t} ${tab}${sub ? '›' + sub : ''}: ${f}`);
      for (const f of await p.evaluate(domContrast, '.appbar')) fails.push(`${t} ${tab} Kopf: ${f}`);
      for (const f of await p.evaluate(domContrast, '.tabbar')) fails.push(`${t} Tab-Leiste: ${f}`);
    }
  }
  assert.deepEqual([...new Set(fails)], [], 'zu wenig Kontrast');
}, { viewport: { width: 390, height: 2400 } });

await check('Ziel ausrechnen: Vorschlag, Übernehmen, Rückgängig; Kontrast in allen Schemata, 320 px ohne Überlauf', async (p) => {
  await open(p);
  const day = (n) => p.evaluate((x) => { const d = new Date(); d.setDate(d.getDate() + x); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }, n);
  const toGoals = async () => { await p.click('.tab[data-tab="plan"]'); await p.click('[data-act="plan-tab"][data-v="goals"]'); await p.waitForTimeout(250); };
  const kcal = () => p.inputValue('[data-change="nutri-goal"][data-set="base"][data-k="kcal"]');
  const num = async (i = 0) => Number((await top(p).locator('.gp-day .tile-value').nth(i).innerText()).replace(/\D/g, ''));
  // Ohne Gewicht: Hinweis statt Rechnung
  await putMeta(p, [['seenChangelogV2', true], ['nutriGoals', [{ from: '2026-01-01', kcal: 2500, protein: 150 }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await toGoals(); await p.click('[data-act="goal-plan"]'); await p.waitForTimeout(350);
  assert.equal(await top(p).locator('[data-gp="take"]').count(), 0);
  await top(p).locator('[data-gp="body"]').click(); await p.waitForTimeout(400);
  assert.equal(await p.locator('.tab.is-active').getAttribute('data-tab'), 'stats');
  // Mit Gewicht, Größe und Geschlecht
  await putMeta(p, [['bodyProfile', { heightCm: 182, sex: 'm' }], ['bodyWeights', [{ id: 'a', date: await day(-6), kg: 82 }, { id: 'b', date: await day(-3), kg: 82 }, { id: 'c', date: await day(0), kg: 82 }]]]);
  for (const t of ['graphit', 'ozean', 'violett', 'limette', 'rot', 'gelb', 'orange', 'papier', 'sand']) {
    await p.evaluate((id) => localStorage.setItem('ironlog_theme', id), t);
    await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(250);
    await toGoals(); await p.click('[data-act="goal-plan"]'); await p.waitForTimeout(350);
    assert.deepEqual(await p.evaluate(domContrast, '#sheet-root .layer.is-open .panel'), [], t);
  }
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('#sheet-root .panel-body, #sheet-root .gp-day, #sheet-root .gp-macro')].every((e) => e.scrollWidth <= e.clientWidth + 1)), 'nichts ragt heraus');
  await top(p).locator('[data-gp="dir"][data-v="keep"]').click(); await p.waitForTimeout(150);
  const keep = await num();
  await top(p).locator('[data-gp="dir"][data-v="lose"]').click(); await p.waitForTimeout(150);
  await top(p).locator('[data-gp="pace"][data-v="0"]').click(); await p.waitForTimeout(150);
  const slow = await num();
  await top(p).locator('[data-gp="pace"][data-v="1"]').click(); await p.waitForTimeout(150);
  const mid = await num();
  assert.ok(keep > slow && slow > mid, `${keep} > ${slow} > ${mid}`);
  await top(p).locator('[data-gp="take"]').click(); await p.waitForTimeout(400);
  assert.equal(Number(await kcal()), mid);
  assert.equal(await p.inputValue('[data-change="nutri-goal"][data-set="base"][data-k="protein"]'), '150', 'eigenes Eiweißziel bleibt');
  await p.locator('#toast-root button', { hasText: 'Rückgängig' }).click(); await p.waitForTimeout(300);
  assert.equal(await kcal(), '2500');
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300); await toGoals();
  assert.equal(await kcal(), '2500', 'Rückgängig bleibt gespeichert');
}, { viewport: { width: 320, height: 700 }, hasTouch: true });

await check('Ernährung: Suche mit Menge („skyr 250“, „2 becher skyr“) füllt die Menge vor, Zahl im Namen bleibt Name', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['nutriFoods', [
    { id: 'f1', name: 'Skyr', per100: { kcal: 60, protein: 11 }, portions: [{ id: 'p1', label: 'Becher', grams: 450 }] },
    { id: 'f2', name: 'Riegel 60', per100: { kcal: 400, protein: 30 } }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="nutrition"]');
  const search = async (q) => { await p.click('[data-act="nutri-add"]'); await p.waitForTimeout(300); await p.fill('[data-n-input="q"]', q); await p.waitForTimeout(150); return (await top(p).locator('.pick-row').first().innerText()).replace(/\s+/g, ' '); };
  assert.match(await search('skyr 250'), /250 g · 150 kcal/);
  await p.keyboard.press('Enter'); await p.waitForTimeout(350);
  assert.equal(await p.inputValue('#namount-g'), '250');
  await p.keyboard.press('Enter'); await p.waitForTimeout(350);
  assert.match(await p.locator('.nrow-sub').first().innerText(), /250 g/);
  assert.match(await search('2 becher skyr'), /2 × Becher · 540 kcal/);
  await p.click('[data-n="pick"]'); await p.waitForTimeout(350);
  assert.deepEqual([await p.inputValue('#namount-f'), await p.inputValue('#namount-g')], ['2', '900']);
  await top(p).locator('[data-act="layer-close"]').click(); await p.waitForTimeout(350);
  assert.match(await search('riegel 60'), /400 kcal .* 100 g/, 'Zahl gehört zum Namen');
});

await check('Handy: Statistik › Verlauf → Ernährung weitet die Seite nicht, Tab-Leiste bleibt im Bild', async (p) => {
  await open(p); await closeChangelog(p);
  for (const [from, to] of [['history', 'nutrition'], ['body', 'nutrition'], ['history', 'plan']]) {
    await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
    await p.locator(`[data-act="stats-tab"][data-v="${from}"]`).first().click(); await p.waitForTimeout(400);
    await p.click(`.tab[data-tab="${to}"]`); await p.waitForTimeout(600);
    const m = await p.evaluate(() => ({ iw: innerWidth, sw: document.documentElement.scrollWidth, bar: document.querySelector('.tabbar').getBoundingClientRect().bottom, ih: innerHeight }));
    assert.equal(m.iw, 390, `${from} → ${to}: Layout-Breite ${m.iw}`);
    assert.ok(m.sw <= 390 && m.bar <= m.ih, `${from} → ${to}: Seite ${m.sw} px, Tab-Leiste unten ${m.bar} von ${m.ih}`);
  }
}, { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

await check('Samsung Internet: Hinweis zum erzwungenen Dunkelmodus nur dort unter Farbschema', async (p) => {
  await open(p); await closeChangelog(p);
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(250);
  assert.equal(await p.locator('[data-key="samsung-dark"]').count(), 0, 'Chrome: kein Hinweis');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-DE', serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36' });
  try {
    const s = await ctx.newPage();
    await open(s); await closeChangelog(s);
    await s.click('.tab[data-tab="data"]'); await s.waitForTimeout(250);
    assert.equal(await s.locator('#view-data [data-key="samsung-dark"]').count(), 1, 'Samsung: Hinweis da');
  } finally { await ctx.close(); }
});

await check('Farbschema: Auswahl unter Daten stellt die App um, bleibt nach Neuladen, Kontraste stimmen in jedem Schema', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="data"]'); await p.waitForTimeout(250);
  const opts = p.locator('.theme-opt');
  assert.equal(await opts.count(), 0);
  await p.locator('[data-act="fold-card"][data-fold="data-theme"]').click(); await p.waitForTimeout(250);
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
    assert.equal(m.metaScheme, `only ${kind}`, `${id}: native Bedienelemente ${kind}`);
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
  assert.equal(m.bodyBg, 'rgb(242, 243, 247)');   // Design 4.2: grauer Grund, weiße Karten
  assert.equal(m.metaColor, '#f2f3f7');
  // die App selbst ist umgestellt: Karten hell, Schrift dunkel
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  const card = await p.evaluate(() => { const c = document.querySelector('#view-stats .card'); const s = getComputedStyle(c); return [s.backgroundColor, s.color]; });
  assert.deepEqual(card, ['rgb(255, 255, 255)', 'rgb(20, 23, 28)']);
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
  if (!process.env.E2E_ONLY || name.includes(process.env.E2E_ONLY)) try {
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

{
  // Erzwungener Dunkelmodus (Chrome „Dunkles Design für Websites“ / WebView): die App darf nicht umgefärbt werden –
  // weder der helle Grund von „Papier“ noch der gewählte Tag in „Rot“ (Meldung von Android, 4.2.2)
  const name = 'Erzwungener Dunkelmodus des Browsers färbt die Schemata nicht um (hell und dunkel)';
  let fd = null;
  if (!process.env.E2E_ONLY || name.includes(process.env.E2E_ONLY)) try {
    fd = await chromium.launch({
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
      args: ['--no-sandbox', '--blink-settings=forceDarkModeEnabled=true']
    });
    const pixel = async (p, x, y) => {
      const b64 = (await p.screenshot({ clip: { x, y, width: 1, height: 1 } })).toString('base64');
      return p.evaluate(async (s) => {
        const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
        const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
        return Array.from(g.getImageData(0, 0, 1, 1).data.slice(0, 3));
      }, b64);
    };
    for (const [theme, expBg] of [['papier', [242, 243, 247]], ['rot', [0, 0, 0]]]) {
      const ctx = await fd.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block' });
      await ctx.addInitScript((t) => localStorage.setItem('ironlog_theme', t), theme);
      const p = await ctx.newPage();
      await open(p); await closeChangelog(p);
      assert.deepEqual(await pixel(p, 3, 400), expBg, `${theme}: Seitengrund unverändert`);
      const day = await p.evaluate(() => { const r = document.querySelector('.day.is-selected .day-num').getBoundingClientRect(); return [Math.round(r.left + 4), Math.round(r.top + r.height / 2)]; });
      const acc = await p.evaluate(() => getComputedStyle(document.querySelector('.day.is-selected .day-num')).backgroundColor.match(/\d+/g).slice(0, 3).map(Number));
      const got = await pixel(p, ...day);
      assert.ok(got.every((v, i) => Math.abs(v - acc[i]) <= 3), `${theme}: gewählter Tag in Akzentfarbe ${acc} (gezeichnet ${got})`);
      await ctx.close();
    }
    results.push([true, name]);
  } catch (err) {
    results.push([false, name, err.message.split('\n')[0]]);
    if (process.env.E2E_ONLY) console.error(err.stack);
  } finally {
    if (fd) await fd.close();
  }
}

await check('Unterarm und Unterschenkel: im Check-in erfassen (L/R, entspannt/angespannt), Figur zeigt Werte und Farbzonen', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true], ['bodyProfile', { heightCm: 182, sex: 'm' }]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(200);
  await p.locator('[data-act="stats-tab"][data-v="body"]').click(); await p.waitForTimeout(300);
  await p.locator('[data-act="body-checkin"]').first().click(); await p.waitForTimeout(350);
  await top(p).locator('#bc-kg, input[data-n-input="kg"]').first().fill('90');
  await top(p).locator('[data-n="measures"]').click(); await p.waitForTimeout(300);
  // zunächst ein Wert für beide Seiten
  for (const k of ['forearm_r', 'forearm_t', 'calf_r', 'calf_t']) assert.equal(await top(p).locator(`input[data-k="${k}"]`).count(), 1, k);
  assert.equal(await top(p).locator('input[data-k="forearmL_r"]').count(), 0);
  // links/rechts getrennt
  await top(p).locator('input[data-n-input="sided"]').check(); await p.waitForTimeout(250);
  const vals = { forearmL_r: '31', forearmL_t: '32,8', forearmR_r: '31,5', forearmR_t: '32,4', calfL_r: '41', calfL_t: '42,6', calfR_r: '40,5', calfR_t: '41' };
  for (const [k, v] of Object.entries(vals)) await top(p).locator(`input[data-k="${k}"]`).fill(v);
  assert.equal(await top(p).locator('input[data-k="calfL_t"]').getAttribute('aria-label'), 'Unterschenkel L angespannt in cm');
  await top(p).locator('form > button[type="submit"]').click(); await p.waitForTimeout(500);
  assert.equal(await p.locator('#sheet-root .layer.is-open').count(), 0, 'Check-in gespeichert');
  // gespeichert wie die anderen Umfänge
  const saved = await p.evaluate(() => new Promise((res) => { const rq = indexedDB.open('GymProgressDB', 1); rq.onsuccess = () => { const g = rq.result.transaction(['meta']).objectStore('meta').get('bodyWeights'); g.onsuccess = () => res(g.result.value[0].m); }; }));
  assert.deepEqual(saved, { forearmL_r: 31, forearmL_t: 32.8, forearmR_r: 31.5, forearmR_t: 32.4, calfL_r: 41, calfL_t: 42.6, calfR_r: 40.5, calfR_t: 41 });
  // Figur: Werte je Seite und vier Farbzonen (zwei Unterarme, zwei Unterschenkel)
  await p.locator('[data-act="fold-card"][data-fold="body-viz"]').click(); await p.waitForTimeout(250);
  const fig = (await p.locator('.bfig-svg').textContent()).replace(/\s+/g, ' ');
  assert.match(fig, /Unterarm L 31 cm ?R 31,5 cm/);
  assert.match(fig, /Unterschenkel L 41 cm ?R 40,5 cm/);
  assert.equal(await p.locator('.bfig-zones rect').count(), 4);
  assert.equal(await p.evaluate(() => { const s = document.querySelector('.bfig-svg').getBoundingClientRect(); return [...document.querySelectorAll('.bfig-svg text')].every((t) => { const r = t.getBoundingClientRect(); return r.left >= s.left - 1 && r.right <= s.right + 1 && r.bottom <= s.bottom + 1; }); }), true, 'Beschriftung bleibt im Bild');
  // Tabelle „Aktuelle Maße“
  await p.locator('[data-act="fold-card"][data-fold="body-measures"]').click(); await p.waitForTimeout(250);
  const table = (await p.locator('.bm-table').first().innerText()).replace(/\u00AD/g, '').replace(/\s+/g, ' ');   // weiche Trennstelle in „Unter­schenkel“
  assert.match(table, /Unterarm links 31 32,8 Unterarm rechts 31,5 32,4/);
  assert.match(table, /Unterschenkel links 41 42,6 Unterschenkel rechts 40,5 41/);
  // Bearbeiten: Schalter „links/rechts“ steht, die Seitenwerte sind da und überleben eine Korrektur nur des Gewichts
  const readM = () => p.evaluate(() => new Promise((res) => { const rq = indexedDB.open('GymProgressDB', 1); rq.onsuccess = () => { const g = rq.result.transaction(['meta']).objectStore('meta').get('bodyWeights'); g.onsuccess = () => res(g.result.value[0]); }; }));
  const openEdit = async () => {
    const edit = p.locator('[data-act="body-edit"]').first();
    if (!(await p.locator('[data-act="body-toggle"]').count())) { await p.locator('[data-act="body-list-toggle"]').click(); await p.waitForTimeout(350); }
    if (!(await edit.isVisible().catch(() => false))) { await p.locator('[data-act="body-toggle"]').first().click(); await p.waitForTimeout(350); }
    await edit.click(); await p.waitForTimeout(400);
  };
  await openEdit();
  assert.equal(await top(p).locator('input[data-n-input="sided"]').isChecked(), true, 'Schalter links/rechts ist an');
  assert.equal(await top(p).locator('input[data-k="forearmL_r"]').inputValue(), '31');
  assert.equal(await top(p).locator('input[data-k="calfR_r"]').inputValue(), '40,5');
  await top(p).locator('#bc-kg, input[data-n-input="kg"]').first().fill('89,5');
  await top(p).locator('form > button[type="submit"]').click(); await p.waitForTimeout(500);
  const after = await readM();
  assert.equal(after.kg, 89.5);
  assert.deepEqual(after.m, saved, 'alle Seitenwerte noch da');
  // bewusst auf „gemeinsam“ umgestellt: Seitenwerte werden durch die gemeinsamen ersetzt
  await openEdit();
  await top(p).locator('input[data-n-input="sided"]').uncheck(); await p.waitForTimeout(250);
  await top(p).locator('input[data-k="forearm_r"]').fill('31,2');
  await top(p).locator('form > button[type="submit"]').click(); await p.waitForTimeout(500);
  assert.deepEqual((await readM()).m, { forearm_r: 31.2 });
  // neuer Check-in merkt sich links/rechts vom letzten mit Seitenwerten
  await putMeta(p, [['bodyWeights', [{ id: 'alt', date: '2026-01-05', kg: 91, m: { calfL_r: 40, calfR_r: 40.2 } }]]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(200);
  await p.locator('[data-act="stats-tab"][data-v="body"]').click(); await p.waitForTimeout(300);
  await p.locator('[data-act="body-checkin"]').first().click(); await p.waitForTimeout(350);
  await top(p).locator('[data-n="measures"]').click(); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('input[data-n-input="sided"]').isChecked(), true, 'Vorgabe aus dem letzten Check-in');
}, { viewport: { width: 375, height: 667 }, hasTouch: true });

/** Eine Einheit mit einem Satz abschließen (Training-Tab). */
async function finishUnit(p) {
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  await p.locator('.set-row input[data-field="weight"]').first().fill('60');
  await p.locator('.set-row input[data-field="reps"]').first().fill('8');
  await p.waitForTimeout(300);
  await p.click('[data-act="finish"]'); await p.waitForTimeout(400);
  const choice = top(p).locator('[data-choice="all"]');
  if (await choice.count()) { await choice.click(); await p.waitForTimeout(400); }
  await p.waitForTimeout(900);
}
/** Grober Fingerabdruck des Kartenbilds: Größe, Anteil nicht-schwarzer Punkte, Prüfsumme. */
const cardPrint = (p) => p.evaluate(() => {
  const c = document.querySelector('#recap-canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let lit = 0; let sum = 0;
  for (let i = 0; i < d.length; i += 4 * 97) { if (d[i] + d[i + 1] + d[i + 2] > 60) lit++; sum = (sum * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) >>> 0; }
  return { w: c.width, h: c.height, lit, sum };
});


/** Legt eine Einheit von vor einer Woche in den Verlauf (Push: erste drei Übungen, je 60 × 8 und 60 × 7) und lädt neu. */
async function seedLastWeek(p) {
  await p.evaluate(() => new Promise((res, rej) => {
    const rq = indexedDB.open('GymProgressDB', 1);
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction(['splits', 'sessions', 'meta'], 'readwrite');
      tx.objectStore('splits').getAll().onsuccess = (e) => {
        const push = e.target.result.find((s) => /Push/.test(s.name));
        const d = new Date(Date.now() - 7 * 864e5);
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        tx.objectStore('sessions').put({ id: 'seed-vorwoche', date: iso, splitId: push.id, splitName: push.name, timestamp: d.getTime(),
          entries: push.items.slice(0, 3).map((it) => ({ exerciseId: it.exerciseId, machineId: it.defaultMachineId, sets: [{ weight: 60, reps: 8, completed: true }, { weight: 60, reps: 7, completed: true }] })) });
        tx.objectStore('meta').put({ key: 'seenChangelogV2', value: true });
      };
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = rej;
    };
    rq.onerror = rej;
  }));
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(400);
  await closeChangelog(p);
}
/** Zweite Übung des Push-Tags (drei Sätze – klappt nicht nach zwei Sätzen zu), aufgeklappt. */
async function secondEntry(p) {
  await p.click('.tab[data-tab="workout"]');
  await p.waitForTimeout(200);
  const pushChip = p.locator('#view-workout [data-act="pick-split"]', { hasText: 'Push' }).first();
  if ((await pushChip.getAttribute('aria-pressed')) !== 'true') {
    await pushChip.click();
    await p.waitForTimeout(400);
  }
  const card = p.locator('#view-workout [id^="entry-"]').nth(1);
  if (!(await card.locator('.set-row input[data-field="weight"]').first().isVisible().catch(() => false))) { await card.locator('[data-act="toggle-entry"]').first().click(); await p.waitForTimeout(400); }
  await card.scrollIntoViewIfNeeded();
  const sets = card.locator('.set');
  const fill = async (k, w, r) => { await sets.nth(k).locator('input[data-field="weight"]').fill(String(w)); await sets.nth(k).locator('input[data-field="reps"]').fill(String(r)); };
  const tick = async (k) => { await sets.nth(k).locator('.set-check').click(); };
  return { card, sets, fill, tick };
}


await check('Bestwert am Satz: Marke mit der richtigen Zahl, Animation und Meldung; Wiederholung ohne zweite Marke; ohne Vorgeschichte nichts', async (p) => {
  await open(p);
  await closeChangelog(p);
  // ohne Vorgeschichte: kein Bestwert, egal wie schwer
  let e = await secondEntry(p);
  await e.fill(0, 300, 5); await e.tick(0); await p.waitForTimeout(400);
  assert.equal(await p.locator('.pr-badge, .pr-burst-ring, .pr-burst-label').count(), 0, 'erste Einheit ist der Ausgangswert');
  await e.tick(0); await p.waitForTimeout(300);

  await seedLastWeek(p);                                              // Vorwoche: 60 × 8 · 60 × 7
  e = await secondEntry(p);
  await e.fill(0, 60, 8); await e.tick(0); await p.waitForTimeout(400);
  assert.equal(await p.locator('.pr-badge').count(), 0, 'gleiche Leistung ist kein Bestwert');
  await e.tick(0); await p.waitForTimeout(300);
  // mehr Wiederholungen: Marke + Animation + Meldung
  await e.fill(0, 60, 10); await e.tick(0); await p.waitForTimeout(200);
  assert.equal(await p.locator('.pr-burst-ring').count(), 1, 'Druckwelle');
  assert.match(await p.locator('.pr-burst-label').innerText(), /NEUER (BESTWERT|e1RM-PR)!/);
  const burst = await p.evaluate(() => { const r = document.querySelector('.pr-burst-ring').getBoundingClientRect(); const c = document.querySelector('.set:has(.pr-badge) .set-check').getBoundingClientRect(); return [r.left + r.width / 2 - (c.left + c.width / 2), r.top + r.height / 2 - (c.top + c.height / 2)]; });
  assert.ok(Math.abs(burst[0]) < 30 && Math.abs(burst[1]) < 30, `Druckwelle sitzt am Haken (${burst})`);
  assert.match(await e.sets.nth(0).locator('.pr-badge').innerText(), /Bestwert · Pin 60 × 10/i);
  assert.match(await p.locator('.toast').last().innerText(), /Neuer PR bei .*Pin 60 × 10/);
  await p.waitForTimeout(1500);
  assert.equal(await p.locator('.pr-burst-ring, .pr-burst-label').count(), 0, 'Animation räumt sich auf');
  // derselbe Satz noch einmal: keine zweite Marke, keine Animation
  await e.fill(1, 60, 10); await e.tick(1); await p.waitForTimeout(250);
  assert.equal(await p.locator('.pr-burst-ring').count(), 0);
  assert.equal(await e.card.locator('.pr-badge').count(), 1, 'Wiederholung bekommt keine zweite Marke');
  // schwerer als je zuvor: Stufen-PR mit der Last des Satzes
  await e.tick(1); await p.waitForTimeout(300);
  await e.fill(1, 65, 5); await e.tick(1); await p.waitForTimeout(300);
  assert.match(await e.sets.nth(1).locator('.pr-badge').innerText(), /Stufen-PR · Pin 65/i);
  assert.match(await p.locator('.toast').last().innerText(), /Pin 65 \(bisher Pin 60\)/);
  // bleibt nach Neuladen sichtbar, ohne erneute Animation
  await p.waitForTimeout(1300);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(500);
  await p.click('.tab[data-tab="workout"]'); await p.waitForTimeout(300);
  assert.equal(await p.locator('.pr-badge').count(), 2, 'Marken kommen aus den Daten, nicht aus dem Moment');
  assert.equal(await p.locator('.pr-burst-ring').count(), 0, 'beim Neuzeichnen keine Animation');
});

await check('Bestwert am Satz in kg mit Komma („62,5“), bei „Bewegung reduzieren“ ohne Animation; kleines iPhone', async (p) => {
  await open(p);
  await closeChangelog(p);
  await seedLastWeek(p);
  const e = await secondEntry(p);
  // Gerät auf kg stellen: so laufen die kg-Texte (Marke und Meldung) durch den Browser
  await e.card.locator('[data-act="toggle-unit"]').click(); await p.waitForTimeout(2600);
  await e.fill(0, '62,5', 8); await e.tick(0); await p.waitForTimeout(200);
  assert.equal(await p.locator('.pr-burst-ring, .pr-burst-label').count(), 0, 'keine Animation');
  assert.match(await e.sets.nth(0).locator('.pr-badge').innerText(), /Gewichts-PR · 62,5 kg/i);
  assert.match(await p.locator('.toast').last().innerText(), /Neuer PR bei .*: 62,5 kg \(bisher 60 kg\)/);
  // Zusammenfassung der zugeklappten Übung liest den Text mit Komma (vorher „– × 8“)
  assert.match(await e.card.locator('.ex-sub').textContent(), /62,5 × 8/);
  await p.waitForTimeout(3300);
  await e.fill(1, 60, 12); await e.tick(1); await p.waitForTimeout(250);
  assert.match(await e.sets.nth(1).locator('.pr-badge').innerText(), /e1RM-PR · 84 kg/i);
  assert.match(await p.locator('.toast').last().innerText(), /84 kg e1RM \(bisher 77,6 kg\)/);
  const fit = await e.sets.nth(0).evaluate((el) => { const b = el.querySelector('.pr-badge').getBoundingClientRect(); const s = el.getBoundingClientRect(); return b.left >= s.left && b.right <= s.right + 0.5 && document.documentElement.scrollWidth <= window.innerWidth; });
  assert.ok(fit, 'Marke passt in die Satzzeile, nichts schiebt die Seite breiter');
}, { viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' });

await check('Workout-Recap: Karte in drei Stilen, Export als PNG, im Verlauf erreichbar; gesperrt bei ungespeicherten Änderungen', async (p) => {
  await open(p);
  await closeChangelog(p);
  await finishUnit(p);
  const banner = p.locator('#view-workout .recap-banner');
  assert.match(await banner.innerText(), /Workout-Recap bereit/);
  await banner.locator('[data-act="open-recap"]').click(); await p.waitForTimeout(600);
  const sheet = top(p);
  assert.deepEqual(await sheet.locator('[data-recap-style]').allInnerTexts(), ['OLED Carbon', 'Nebula Glow', 'Telemetrie']);
  const first = await cardPrint(p);
  assert.deepEqual([first.w, first.h], [1080, 1350]);
  assert.ok(first.lit > 200, 'Karte ist gezeichnet');
  const prints = [first.sum];
  for (const id of ['glow', 'grid']) {
    await sheet.locator(`[data-recap-style="${id}"]`).click(); await p.waitForTimeout(350);
    prints.push((await cardPrint(p)).sum);
  }
  assert.equal(new Set(prints).size, 3, 'drei verschiedene Bilder');
  // Rechner: Download mit sprechendem Namen; ein Doppeltipp lädt nur einmal herunter
  assert.match(await sheet.locator('[data-recap-export]').innerText(), /Recap als PNG speichern/);
  let downloads = 0;
  p.on('download', () => { downloads++; });
  const [dl] = await Promise.all([p.waitForEvent('download'), sheet.locator('[data-recap-export]').dblclick()]);
  await p.waitForTimeout(800);
  assert.equal(downloads, 1, 'Doppeltipp: ein Download');
  assert.match(dl.suggestedFilename(), /^ironlog-recap-\d{4}-\d{2}-\d{2}\.png$/);
  const bytes = await readFile(await dl.path());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG-Kennung');
  assert.equal(bytes.readUInt32BE(16), 1080); assert.equal(bytes.readUInt32BE(20), 1350);
  await sheet.locator('[data-act="layer-close"]').click(); await p.waitForTimeout(400);
  // ungespeicherte Änderung: Hinweis bleibt (Fokus!), Knopf gesperrt
  await p.locator('.set-row input[data-field="reps"]').first().fill('9'); await p.waitForTimeout(400);
  assert.match(await banner.innerText(), /Recap nach dem Speichern/);
  assert.equal(await banner.locator('[data-act="open-recap"]').isDisabled(), true);
  // Verlauf: Recap je Einheit
  await p.click('.tab[data-tab="stats"]');
  await p.click('[data-act="stats-tab"][data-v="history"]'); await p.waitForTimeout(300);
  await p.locator('.log.is-workout [data-act="log-toggle"]').first().click(); await p.waitForTimeout(350);
  await p.locator('.log.is-workout [data-act="log-recap"]').first().click(); await p.waitForTimeout(600);
  assert.ok((await cardPrint(p)).lit > 200);
}, { acceptDownloads: true });

await check('Workout-Recap auf dem iPhone: Teilen-Menü statt Download, Doppeltipp und verweigertes Teilen ohne Ersatz-Download', async (p) => {
  await open(p);
  await closeChangelog(p);
  await finishUnit(p);
  await p.locator('[data-act="open-recap"]').click(); await p.waitForTimeout(600);
  const btn = top(p).locator('[data-recap-export]');
  assert.match(await btn.innerText(), /Recap teilen oder sichern/);
  let downloads = 0;
  p.on('download', () => { downloads++; });
  await btn.click(); await p.waitForTimeout(600);
  const shared = await p.evaluate(() => window.__shared);
  assert.ok(shared, 'Teilen-Menü wurde geöffnet');
  assert.match(shared.name, /^ironlog-recap-\d{4}-\d{2}-\d{2}\.png$/);
  assert.equal(shared.type, 'image/png');
  assert.ok(shared.size > 20000);
  assert.equal(downloads, 0, 'kein zusätzlicher Download');
  // Abbrechen: nichts passiert
  await p.evaluate(() => { window.__shareMode = 'abort'; });
  await btn.click(); await p.waitForTimeout(500);
  assert.equal(await p.locator('.toast', { hasText: /nicht möglich|heruntergeladen/ }).count(), 0);
  assert.equal(await top(p).locator('.recap-img').count(), 0);
  // Doppeltipp: ein Teilen-Menü
  await p.evaluate(() => { window.__shareMode = 'slow'; window.__shareCalls = 0; });
  await btn.click(); await btn.click(); await p.waitForTimeout(900);
  assert.equal(await p.evaluate(() => window.__shareCalls), 1, 'nur ein Teilen-Menü');
  // Safari lässt das Teilen nicht zu: Bild zum Gedrückt-halten statt stillem Download
  await p.evaluate(() => { window.__shareMode = 'denied'; });
  await btn.click(); await p.waitForTimeout(700);
  assert.equal(downloads, 0);
  assert.equal(await top(p).locator('.recap-img').count(), 1, 'Bild wird angezeigt');
  assert.match(await top(p).locator('.recap-img').getAttribute('src'), /^data:image\/png;base64,iVBOR/);
  assert.match(await top(p).locator('.recap-hint').innerText(), /gedrückt halten.*In Fotos sichern/);
  await top(p).locator('[data-recap-style="glow"]').click(); await p.waitForTimeout(300);
  assert.equal(await top(p).locator('.recap-img').count(), 0, 'anderer Stil: wieder die Vorschau');
}, {
  userAgent: IPHONE_UA, hasTouch: true,
  initScript: () => {
    let busy = false;
    navigator.canShare = (d) => Boolean(d && d.files && d.files.length);
    navigator.share = async (d) => {
      window.__shareCalls = (window.__shareCalls || 0) + 1;
      if (busy) throw new DOMException('Teilen läuft schon', 'InvalidStateError');
      if (window.__shareMode === 'abort') { const e = new Error('abgebrochen'); e.name = 'AbortError'; throw e; }
      if (window.__shareMode === 'denied') throw new DOMException('keine Geste', 'NotAllowedError');
      if (window.__shareMode === 'slow') { busy = true; await new Promise((r) => setTimeout(r, 600)); busy = false; const e = new Error('abgebrochen'); e.name = 'AbortError'; throw e; }
      const f = d.files[0]; window.__shared = { name: f.name, type: f.type, size: f.size };
    };
  }
});

await check('Workout-Recap in der Android-App: kein wirkungsloser Download, Bild zum Abfotografieren', async (p) => {
  await open(p);
  await closeChangelog(p);
  await finishUnit(p);
  await p.locator('[data-act="open-recap"]').click(); await p.waitForTimeout(600);
  const btn = top(p).locator('[data-recap-export]');
  assert.match(await btn.innerText(), /Recap als Bild anzeigen/);
  let downloads = 0;
  p.on('download', () => { downloads++; });
  await btn.click(); await p.waitForTimeout(700);
  assert.equal(downloads, 0);
  assert.equal(await p.locator('.toast', { hasText: /heruntergeladen/ }).count(), 0, 'keine Erfolgsmeldung für etwas, das nicht passiert');
  assert.equal(await top(p).locator('.recap-img').count(), 1);
  assert.match(await top(p).locator('.recap-hint').innerText(), /Bildschirmfoto/);
}, { userAgent: WEBVIEW_UA, acceptDownloads: true });

await check('Recap nur, wo es etwas zu zeigen gibt: Einheit nur mit Aufwärmsätzen ohne Recap', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="workout"]');
  await trainingDay(p);
  const first = p.locator('.set').first();
  await first.locator('[data-act="set-menu"]').click(); await p.waitForTimeout(300);
  await top(p).locator('[data-choice="warmup"], [data-type="warmup"], button:has-text("Aufwärm")').first().click(); await p.waitForTimeout(300);
  await first.locator('input[data-field="weight"]').fill('20');
  await first.locator('input[data-field="reps"]').fill('10');
  await first.locator('.set-check').click(); await p.waitForTimeout(300);
  await p.click('[data-act="finish"]'); await p.waitForTimeout(400);
  const choice = top(p).locator('[data-choice="all"], [data-choice="checked"]');
  if (await choice.count()) { await choice.first().click(); await p.waitForTimeout(400); }
  await p.waitForTimeout(700);
  assert.equal(await p.locator('#view-workout .recap-banner').count(), 0, 'kein Recap-Hinweis');
  await p.click('.tab[data-tab="stats"]');
  await p.click('[data-act="stats-tab"][data-v="history"]'); await p.waitForTimeout(300);
  await p.locator('.log.is-workout [data-act="log-toggle"]').first().click(); await p.waitForTimeout(350);
  assert.equal(await p.locator('.log.is-workout [data-act="log-recap"]').count(), 0, 'kein Recap im Verlauf');
});

await check('Scanner: Kamera geht aus, auch wenn er beim Umschalten auf die iPhone-Makrokamera geschlossen wird', async (p) => {
  await open(p);
  await closeChangelog(p);
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(200);
  const live = () => p.evaluate(() => window.__tracks.filter((x) => x.live).map((x) => x.label));
  await p.evaluate(() => { window.__macroDelay = 900; });
  await p.locator('[data-act="nutri-scan"]').first().click(); await p.waitForTimeout(300);
  await top(p).locator('[data-act="layer-close"]').click();
  await p.waitForTimeout(1400);
  assert.deepEqual(await live(), [], 'keine Kamera mehr an');
  assert.deepEqual(await p.evaluate(() => window.__tracks.map((x) => x.label).sort()), ['macro', 'wide']);
  await p.evaluate(() => { window.__macroDelay = 0; window.__tracks.length = 0; });
  await p.locator('[data-act="nutri-scan"]').first().click(); await p.waitForTimeout(800);
  assert.deepEqual(await live(), ['macro']);
  await top(p).locator('[data-act="layer-close"]').click(); await p.waitForTimeout(400);
  assert.deepEqual(await live(), []);
}, {
  userAgent: IPHONE_UA, hasTouch: true,
  initScript: () => {
    window.__tracks = [];
    const mk = (label) => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 240; c.getContext('2d').fillRect(0, 0, 320, 240);
      const s = c.captureStream(5);
      for (const tr of s.getTracks()) { const rec = { label, live: true }; window.__tracks.push(rec); const os = tr.stop.bind(tr); tr.stop = () => { rec.live = false; os(); }; tr.getSettings = () => ({ deviceId: label === 'macro' ? 'cam-macro' : 'cam-wide' }); }
      return s;
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: (c) => new Promise((res) => { const exact = c && c.video && c.video.deviceId && c.video.deviceId.exact; setTimeout(() => res(mk(exact ? 'macro' : 'wide')), exact ? (window.__macroDelay || 0) : 0); }),
      enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-wide', label: 'Rückkamera' }, { kind: 'videoinput', deviceId: 'cam-macro', label: 'Rückseitige Dual-Weitwinkel-Kamera' }]
    } });
  }
});

await check('IRONLOG 4.0: Muskel-Heatmap, Scheibenrechner, Recap-Studio', async (p) => {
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

  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

for (const width of [320, 390, 440]) {
  await check(`Ernährung ${width}: Nährwert-Import aus Zwischenablage und Textfeld, Vorschau, Summen, gewählter Tag`, async (p, ctx) => {
    await open(p);
    await putMeta(p, [['seenChangelogV2', true]]);
    await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
    await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(250);
    assert.deepEqual(await p.locator('.npower-btn').evaluateAll((els) => els.map((e) => e.textContent.trim().split(/\s/)[0])), ['Daily', 'Import']);
    const vals = () => top(p).locator('[data-n-input="val"]').evaluateAll((els) => els.map((e) => e.value));

    // Zwischenablage blockiert → Hinweis, Textfeld bleibt nutzbar
    await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: () => Promise.reject(new Error('blockiert')) } }); });
    await p.click('[data-act="nutri-paste"]'); await p.waitForTimeout(350);
    await top(p).locator('[data-n="clip"]').click();
    assert.match(await top(p).locator('.form-error').innerText(), /Kein Zugriff auf die Zwischenablage/);
    // Unbrauchbarer Text → Hinweis, kein Eintrag
    await top(p).locator('#np-text').fill('Hallo Welt');
    await top(p).locator('button[type="submit"]').click();
    assert.match(await top(p).locator('.form-error').innerText(), /Keine Nährwerte erkannt/);
    assert.equal(await p.evaluate(() => [...document.querySelectorAll('.layer.is-open button, .layer.is-open textarea')].every((e) => e.getBoundingClientRect().height >= 44 || e.closest('.panel-head'))), true, 'Tippflächen ≥ 44');
    // Kompakte Zeile über das Textfeld
    await top(p).locator('#np-text').fill('1250, 110, 45, 55, 8');
    await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(400);
    assert.deepEqual(await vals(), ['1250', '110', '45', '55', '8']);
    assert.equal(await p.locator('.nrow').count(), 0, 'erst nach „Speichern“ im Tagebuch');
    assert.equal(await top(p).locator('button[type="submit"]').innerText(), 'Speichern');
    await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(400);
    assert.equal(await p.locator('.nrow').count(), 1);

    // Text mit Labels aus der Zwischenablage, Wert in der Vorschau korrigieren
    await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'Weihnachtsessen\nKalorien: 1250\nKohlenhydrate: 110\nEiweiß: 45\nFett: 55\nBallaststoffe: 8' } }); });
    await p.click('[data-act="nutri-paste"]'); await p.waitForTimeout(350);
    await top(p).locator('[data-n="clip"]').click(); await p.waitForTimeout(400);
    assert.equal(await top(p).locator('[data-n-input="name"]').inputValue(), 'Weihnachtsessen');
    assert.deepEqual(await vals(), ['1250', '110', '45', '55', '8']);
    await top(p).locator('[data-k="kcal"]').fill('1000');
    await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(400);
    assert.equal(await p.locator('.nrow').count(), 2);
    assert.match(await p.locator('.nlist').innerText(), /Weihnachtsessen/);
    const summary = await p.locator('#view-nutrition').innerText();
    for (const re of [/2\.250/, /220/, /90/, /110/, /16/]) assert.match(summary, re);

    // Anderer Tag: Eintrag landet dort
    await p.click('[data-act="nutri-day"][data-dir="-1"]'); await p.waitForTimeout(300);
    assert.equal(await p.locator('.nrow').count(), 0);
    await p.click('[data-act="nutri-paste"]'); await p.waitForTimeout(350);
    await top(p).locator('[data-n="clip"]').click(); await p.waitForTimeout(400);
    await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(400);
    assert.equal(await p.locator('.nrow').count(), 1);
    await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
    await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(300);
    assert.equal(await p.locator('.nrow').count(), 2, 'nach Neuladen: heute weiterhin zwei');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  }, { viewport: { width, height: 844 } });
}

await check('Kalorien mit Tausenderpunkt: Tagesziel „2.500“ und Schnell-Eintrag „1.200“ werden wie in der Vorschau gespeichert', async (p) => {
  await open(p);
  await putMeta(p, [['seenChangelogV2', true]]);
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);
  await p.click('.tab[data-tab="plan"]'); await p.click('[data-act="plan-tab"][data-v="goals"]'); await p.waitForTimeout(250);
  const kcal = p.locator('[data-change="nutri-goal"][data-set="base"][data-k="kcal"]');
  await kcal.fill('2.500'); await kcal.press('Tab'); await p.waitForTimeout(300);
  assert.equal(await kcal.inputValue(), '2500', 'Ziel 2500 kcal, nicht 3');
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(250);
  await p.click('[data-act="nutri-quick"]'); await p.waitForTimeout(300);
  await top(p).locator('[data-k="kcal"]').fill('1.200'); await p.waitForTimeout(200);
  assert.match(await top(p).locator('.nimpact-add').innerText(), /1\.200 kcal \(48 %\)/);
  await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('.nrow-end b').first().innerText(), '1.200', 'gespeichert wie angezeigt');
  assert.match(await p.locator('.nmeter-goal').first().innerText(), /2\.500 kcal/);
});

await check('Ernährung: Daily-Menü ersetzt Vorlagen (Alle 2 Tage sperrt Zwischentag) & Mahlzeiten-Serie zählt mit', async (p) => {
  await open(p); await closeChangelog(p);
  await p.click('.tab[data-tab="nutrition"]'); await p.waitForTimeout(250);

  // Vorlagen-Knopf und Einzel-Creatine-Zeile sind entfernt; Daily-Knopf & Serien-Symbol stehen bereit
  assert.equal(await p.locator('[data-act="nutri-templates"]').count(), 0);
  assert.equal(await p.locator('.ncreatine').count(), 0);
  assert.equal(await p.locator('.nstreak').innerText(), '0');
  assert.match(await p.locator('[data-act="nutri-dailies"]').innerText(), /Daily\s+0\/1/);

  // Daily öffnen -> Creatine abhaken -> eigenen Haken „Omega 3“ (Alle 2 Tage, Start vorgestern) anlegen
  await p.click('[data-act="nutri-dailies"]'); await p.waitForTimeout(300);
  await top(p).locator('[data-daily-toggle="daily_creatine"]').click(); await p.waitForTimeout(200);
  assert.match(await p.locator('[data-act="nutri-dailies"]').innerText(), /Daily\s+1\/1/);

  const twoDaysAgo = await p.evaluate(() => {
    const d = new Date(); d.setDate(d.getDate() - 2);
    return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  });
  await top(p).locator('[data-daily-add]').click(); await p.waitForTimeout(300);
  await top(p).locator('[data-daily-suggest="Omega 3"]').click();
  await top(p).locator('[data-daily-sched="interval"]').click();
  await top(p).locator('input[name="startDate"]').fill(twoDaysAgo);
  await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(300);

  // Heute (Tag +2) ist Omega 3 fällig & abhakbar
  const om3Due = top(p).locator('.ndaily-row:not(.is-locked)', { hasText: 'Omega 3' });
  assert.equal(await om3Due.count(), 1);
  await om3Due.locator('[data-daily-toggle]').click(); await p.waitForTimeout(200);
  assert.match(await p.locator('[data-act="nutri-dailies"]').innerText(), /Daily\s+2\/2/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(250);

  // Gestern (Tag +1) ist Omega 3 gesperrt & nicht abhakbar
  await p.click('[data-act="nutri-day"][data-dir="-1"]'); await p.waitForTimeout(250);
  await p.click('[data-act="nutri-dailies"]'); await p.waitForTimeout(300);
  const om3Locked = top(p).locator('.ndaily-row.is-locked', { hasText: 'Omega 3' });
  assert.equal(await om3Locked.count(), 1);
  assert.equal(await om3Locked.locator('.ndaily-main').isDisabled(), true);
  assert.match(await om3Locked.innerText(), /Wieder: Heute/);
  await top(p).locator('[data-act="layer-close"]').first().click(); await p.waitForTimeout(250);

  // Zurück zu Heute -> Mahlzeit eintragen -> Serie springt auf 1 (heute aktiv)
  await p.click('[data-act="nutri-today"]'); await p.waitForTimeout(250);
  await p.click('[data-act="nutri-quick"]'); await p.waitForTimeout(300);
  await top(p).locator('#nq-name').fill('Skyr');
  await top(p).locator('[data-k="kcal"]').fill('150');
  await top(p).locator('button[type="submit"]').click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('.nstreak.is-today').innerText(), '1');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

await check('Statistik › Fortschritt: Wochenstand mit Nachhol-Erkennung, Vorwoche/Ø4Wo/KW-Vergleich, Wechsel zu Übungen & Kontrast', async (p) => {
  await open(p); await closeChangelog(p);
  await p.evaluate(() => new Promise((res, rej) => {
    const rq = indexedDB.open('GymProgressDB', 1);
    rq.onsuccess = () => {
      const db = rq.result;
      const tx = db.transaction(['splits', 'sessions', 'meta'], 'readwrite');
      tx.objectStore('splits').getAll().onsuccess = (e) => {
        const splits = e.target.result;
        const push = splits.find((s) => /Push/.test(s.name));
        const pull = splits.find((s) => /Pull/.test(s.name));
        const toIsoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const now = new Date();
        const wd = now.getDay() || 7;
        const curMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (wd - 1), 12);
        const shift = (base, days) => toIsoLocal(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, 12));
        const kw16Mon = '2026-04-13';

        const mk = (id, date, sp, entries) => ({ id, date, timestamp: new Date(`${date}T12:00:00Z`).getTime(), splitId: sp.id, splitName: sp.name, isRestDay: false, entries });
        const pushItems = push.items.slice(0, 3);
        const sess = [
          // KW 16 (Vergleichswoche)
          mk('e2e_kw16', kw16Mon, push, [
            { exerciseId: pushItems[0].exerciseId, machineId: pushItems[0].defaultMachineId, sets: [{ weight: 8, reps: 10 }, { weight: 8, reps: 10 }] },
            { exerciseId: pushItems[2].exerciseId, machineId: pushItems[2].defaultMachineId, sets: [{ weight: 50, reps: 10 }, { weight: 50, reps: 10 }] }
          ]),
          // Vorwoche
          mk('e2e_prev_push', shift(curMon, -7), push, [
            { exerciseId: pushItems[0].exerciseId, machineId: pushItems[0].defaultMachineId, sets: [{ weight: 10, reps: 8 }, { weight: 10, reps: 8 }] },
            { exerciseId: pushItems[1].exerciseId, machineId: pushItems[1].defaultMachineId, sets: [{ weight: 10, reps: 10 }, { weight: 10, reps: 10 }] },
            { exerciseId: pushItems[2].exerciseId, machineId: pushItems[2].defaultMachineId, sets: [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }] }
          ]),
          mk('e2e_prev_pull', shift(curMon, -6), pull, [
            { exerciseId: pull.items[0].exerciseId, machineId: pull.items[0].defaultMachineId, sets: [{ weight: 12, reps: 10 }, { weight: 12, reps: 10 }] }
          ]),
          // Aktuelle Woche: Montag geskippt, am Mittwoch nachgeholt
          { id: 'e2e_cur_skip', date: shift(curMon, 0), timestamp: 100, splitId: push.id, splitName: push.name, isRestDay: true, skipKind: 'skip', entries: [] },
          mk('e2e_cur_wed', shift(curMon, 2), push, [
            { exerciseId: pushItems[0].exerciseId, machineId: pushItems[0].defaultMachineId, sets: [{ weight: 10, reps: 9 }, { weight: 10, reps: 9 }] },
            { exerciseId: pushItems[1].exerciseId, machineId: pushItems[1].defaultMachineId, sets: [{ weight: 10, reps: 9 }, { weight: 10, reps: 9 }] },
            { exerciseId: pushItems[2].exerciseId, machineId: pushItems[2].defaultMachineId, sets: [{ weight: 65, reps: 8 }, { weight: 65, reps: 8 }] }
          ])
        ];
        for (const s of sess) tx.objectStore('sessions').put(s);
        tx.objectStore('meta').put({ key: 'seenChangelogV2', value: true });
      };
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = rej;
    };
    rq.onerror = rej;
  }));
  await p.reload(); await p.waitForSelector('html.is-ready'); await p.waitForTimeout(300);

  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(200);
  await p.click('[data-act="stats-tab"][data-v="progress"]'); await p.waitForTimeout(300);

  // Standardansicht ist Wochenstand (ohne e1RM-Hinweis); Detailkarten starten eingeklappt
  assert.equal(await p.locator('[data-act="prog-view"][data-v="week"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await p.locator('#wr-hero-title').count(), 1);
  assert.equal(await p.locator('.wr-plan-item').count(), 0);
  assert.equal(await p.locator('.wr-mrow').count(), 0);
  assert.equal(await p.locator('.wr-ex-head').count(), 0);
  assert.equal(/1RM/i.test(await p.locator('#view-stats').innerText()), false, 'Wochenstand arbeitet ohne e1RM');

  // Detailkarten aufklappen
  await p.locator('[data-act="fold-card"][data-fold="wr-plan"]').click(); await p.waitForTimeout(200);
  await p.locator('[data-act="fold-card"][data-fold="wr-muscles"]').click(); await p.waitForTimeout(200);
  await p.locator('[data-act="fold-card"][data-fold="wr-exercises"]').click(); await p.waitForTimeout(250);

  const txt = await p.locator('#view-stats').innerText();
  assert.match(txt, /Mi nachgeholt/);
  assert.match(txt, /\+5 kg|\+2 Wdh\./);
  assert.equal(/1RM/i.test(txt), false, 'Wochenstand arbeitet ohne e1RM');
  assert.ok(await p.locator('.wr-mrow').count() >= 1);

  // Übungszeile aufklappen & Session-Gruppe ein-/ausklappen
  await p.locator('.wr-ex-head').first().click(); await p.waitForTimeout(300);
  assert.equal(await p.locator('.wr-ex.is-open').count(), 1);
  assert.match(await p.locator('.wr-ex.is-open .wr-ex-voldelta').innerText(), /Volumen-Unterschied/);
  const firstGrp = p.locator('[data-act="wr-grp-toggle"]').first();
  await firstGrp.click(); await p.waitForTimeout(200);
  assert.equal(await firstGrp.getAttribute('aria-expanded'), 'false');
  await firstGrp.click(); await p.waitForTimeout(200);
  assert.equal(await firstGrp.getAttribute('aria-expanded'), 'true');

  // Ø 4 Wo. und KW wählen (KW 16)
  await p.click('[data-act="wr-mode"][data-v="avg4"]'); await p.waitForTimeout(200);
  assert.match(await p.locator('.wr-vs-pill').innerText(), /Ø 4 Wo\./);
  await p.click('[data-act="wr-mode"][data-v="week"]'); await p.waitForTimeout(200);
  await p.selectOption('#wr-compare-week', '2026-04-13'); await p.waitForTimeout(200);
  assert.match(await p.locator('.wr-vs-pill').innerText(), /KW 16/);

  // Kontrast auf befülltem Wochenstand in allen 9 Farbschemata prüfen (nach 170-ms-Farbübergang)
  for (const t of ['graphit', 'ozean', 'violett', 'limette', 'rot', 'gelb', 'orange', 'papier', 'sand']) {
    await p.evaluate((id) => {
      if (id === 'graphit') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', id);
      if (id === 'papier' || id === 'sand') document.documentElement.setAttribute('data-kind', 'light');
      else document.documentElement.removeAttribute('data-kind');
    }, t);
    await p.waitForTimeout(350);
    assert.deepEqual(await p.evaluate(domContrast, '#view-stats'), [], `Wochenstand Kontrast ${t}`);
  }
  await p.evaluate(() => { document.documentElement.removeAttribute('data-theme'); document.documentElement.removeAttribute('data-kind'); });
  await p.waitForTimeout(350);

  // Umschalten auf Übungsdiagramm bleibt voll erhalten; Bestwerte & Verlauf einklappbar
  await p.click('[data-act="prog-view"][data-v="exercise"]'); await p.waitForTimeout(250);
  assert.equal(await p.locator('#prog-ex').count(), 1);
  assert.equal(await p.locator('#prog-chart').count(), 1);
  assert.equal(await p.locator('#fold-prog-bests').count(), 0);
  assert.equal(await p.locator('#fold-prog-hist').count(), 0);
  await p.locator('[data-act="fold-card"][data-fold="prog-bests"]').click(); await p.waitForTimeout(200);
  await p.locator('[data-act="fold-card"][data-fold="prog-hist"]').click(); await p.waitForTimeout(200);
  assert.equal(await p.locator('#fold-prog-bests').count(), 1);
  assert.equal(await p.locator('#fold-prog-hist').count(), 1);

  // Statistik › Übersicht: Muskelgruppen & Konsistenz starten eingeklappt und öffnen sich sauber
  await p.click('[data-act="stats-tab"][data-v="overview"]'); await p.waitForTimeout(250);
  assert.equal(await p.locator('#fold-week-muscles').count(), 0);
  assert.equal(await p.locator('#fold-stats-telem').count(), 0);
  await p.locator('[data-act="fold-card"][data-fold="week-muscles"]').click(); await p.waitForTimeout(200);
  await p.locator('[data-act="fold-card"][data-fold="stats-telem"]').click(); await p.waitForTimeout(200);
  assert.equal(await p.locator('#fold-week-muscles').count(), 1);
  assert.equal(await p.locator('#fold-stats-telem').count(), 1);

  // Schmale Breite 320px ohne Überlauf
  await p.setViewportSize({ width: 320, height: 700 });
  await p.click('[data-act="stats-tab"][data-v="progress"]'); await p.waitForTimeout(200);
  await p.click('[data-act="prog-view"][data-v="week"]'); await p.waitForTimeout(200);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

await check('Körpergewicht-Übungen: nachträglich bearbeiten, variable Prozente, Basis/Zusatz/Gesamt & Kontrast', async (p) => {
  await open(p);
  await closeChangelog(p);

  // 1. Körpergewicht (80 kg) unter Statistik › Körper eintragen
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  await p.click('[data-act="stats-tab"][data-v="body"]'); await p.waitForTimeout(300);
  await p.click('[data-act="body-checkin"]'); await p.waitForTimeout(350);
  await top(p).locator('#bc-kg').fill('80');
  await top(p).locator('form button[type="submit"]').click(); await p.waitForTimeout(450);

  // 2. Bestehende Übung nachträglich bearbeiten (100 % & 1,5 kg Standard, optional +1 kg Gürtel, keine Preset-%-Chips)
  await p.click('.tab[data-tab="plan"]'); await p.waitForTimeout(250);
  await p.click('[data-act="plan-tab"][data-v="library"]'); await p.waitForTimeout(300);
  await p.locator('[data-act="lib-toggle"]').first().click(); await p.waitForTimeout(300);
  await p.locator('[data-act="lib-edit-ex"]').first().click(); await p.waitForTimeout(350);
  await top(p).locator('input[name="bodyweight"]').check(); await p.waitForTimeout(150);
  assert.equal(await top(p).locator('input[name="bwPct"]').inputValue(), '100');
  assert.equal(await top(p).locator('input[name="bwClothingKg"]').inputValue(), '1,5');
  assert.equal(await top(p).locator('.bw-subfields button').count(), 0, 'keine Preset-%-Knöpfe');
  assert.match(await top(p).locator('[data-bw-preview]').innerText(), /81,5 kg/);
  await top(p).locator('input[name="bwBelt"]').check(); await p.waitForTimeout(150);
  assert.match(await top(p).locator('[data-bw-preview]').innerText(), /82,5 kg/);
  await top(p).locator('form button[type="submit"]').click(); await p.waitForTimeout(350);

  // 3. Neue Übung „Push-Ups“ mit freiem Prozentwert (65 % von 81,5 kg = 53 kg Basis)
  await p.click('[data-act="lib-add-ex"]'); await p.waitForTimeout(350);
  await top(p).locator('input[name="name"]').fill('Push-Ups');
  await top(p).locator('input[name="bodyweight"]').check(); await p.waitForTimeout(150);
  await top(p).locator('input[name="bwPct"]').fill('65'); await p.waitForTimeout(150);
  assert.match(await top(p).locator('[data-bw-preview]').innerText(), /53 kg/);
  await top(p).locator('form button[type="submit"]').click(); await p.waitForTimeout(350);

  // 4. Im Training hinzufügen, Zusatzgewicht eintragen & alle 3 Werte + Kontrast in 9 Schemata prüfen
  await p.click('.tab[data-tab="workout"]'); await p.waitForTimeout(300);
  await p.click('[data-act="add-exercise"]'); await p.waitForTimeout(350);
  await top(p).locator('[data-pick]').filter({ hasText: 'Push-Ups' }).first().click(); await p.waitForTimeout(350);

  const card = p.locator('.ex-card').filter({ hasText: 'Push-Ups' }).first();
  await card.scrollIntoViewIfNeeded();
  assert.match(await card.locator('.bw-bar').innerText(), /Basis 53 kg/);
  assert.match(await card.locator('.set-head').innerText(), /\+ KG|\+ kg/i);

  const s0 = card.locator('.set').nth(0);
  await s0.locator('[data-field="weight"]').fill('10');
  await s0.locator('[data-field="reps"]').fill('12');
  await p.waitForTimeout(250);
  const bw0 = await s0.locator('.set-bw-line').innerText();
  assert.match(bw0, /Basis 53[\s\S]*Zusatz \+10[\s\S]*Gesamt 63 kg/);
  await s0.locator('.set-check').click(); await p.waitForTimeout(250);

  const s1 = card.locator('.set').nth(1);
  await s1.locator('[data-field="reps"]').fill('15');
  await s1.locator('.set-check').click(); await p.waitForTimeout(300);
  assert.equal(await s1.locator('[data-field="weight"]').inputValue(), '0');
  const bw1 = await s1.locator('.set-bw-line').innerText();
  assert.match(bw1, /Basis 53[\s\S]*Zusatz 0[\s\S]*Gesamt 53 kg/);

  for (const t of ['graphit', 'ozean', 'violett', 'limette', 'rot', 'gelb', 'orange', 'papier', 'sand']) {
    await p.evaluate((id) => {
      if (id === 'graphit') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', id);
      if (id === 'papier' || id === 'sand') document.documentElement.setAttribute('data-kind', 'light');
      else document.documentElement.removeAttribute('data-kind');
    }, t);
    await p.waitForTimeout(350);
    assert.deepEqual(await p.evaluate(domContrast, '#view-workout'), [], `BW-Training Kontrast ${t}`);
  }
  await p.evaluate(() => { document.documentElement.removeAttribute('data-theme'); document.documentElement.removeAttribute('data-kind'); });
  await p.waitForTimeout(350);

  await p.setViewportSize({ width: 320, height: 700 });
  await p.waitForTimeout(150);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(150);

  // 5. Abschließen, im Verlauf alle 3 Werte prüfen & beim Bearbeiten reines Zusatzgewicht zurückerhalten
  await p.click('[data-act="finish"]'); await p.waitForTimeout(450);
  const finChoice = top(p).locator('[data-choice="checked"], [data-choice="all"]');
  if (await finChoice.count()) { await finChoice.first().click(); await p.waitForTimeout(450); }
  await p.click('.tab[data-tab="stats"]'); await p.waitForTimeout(250);
  await p.click('[data-act="stats-tab"][data-v="history"]'); await p.waitForTimeout(300);
  const wLog = p.locator('#view-stats .log.is-workout').first();
  await wLog.locator('[data-act="log-toggle"]').click();
  const openLog = p.locator('#view-stats .log.is-workout.is-open').first();
  await openLog.waitFor();
  await p.waitForTimeout(350);
  const logTxt = await openLog.innerText();
  assert.match(logTxt, /63 kg\s+\(53 \+10\)\s+× 12/);
  assert.match(logTxt, /53 kg\s+\(53 \+0\)\s+× 15/);

  await openLog.locator('[data-act="log-open"]').first().click(); await p.waitForTimeout(350);
  const editCard = p.locator('#view-workout .ex-card').filter({ hasText: 'Push-Ups' }).first();
  assert.match(await editCard.locator('.bw-bar').innerText(), /Basis 53 kg/);
  assert.equal(await editCard.locator('.set').nth(0).locator('[data-field="weight"]').inputValue(), '10');
  assert.equal(await editCard.locator('.set').nth(1).locator('[data-field="weight"]').inputValue(), '0');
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
