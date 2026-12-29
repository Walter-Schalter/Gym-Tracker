// Plan und Kalender: Erwartungen von Hand aus dem Kalender 2026/2027 hergeleitet.
process.env.TZ = 'Europe/Berlin';                       // damit die Zeitumstellung wirklich geprüft wird
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { planCalendar, dayStatus, monthOverview, trainingDay } from '../js/plan-calendar.js';

const tag = (id, name, isRest = false) => ({ id, name, isRest, items: isRest ? [] : [{ exerciseId: 'ex1' }] });
/** Mo Push, Di Pull, Mi Pause, Do Beine, Fr bis So Pause */
const PLAN = [tag('push', 'Montag – Push'), tag('pull', 'Dienstag – Pull'), tag('p1', 'Mittwoch – Pause', true),
  tag('beine', 'Donnerstag – Beine'), tag('p2', 'Freitag, Samstag & Sonntag – Pause', true)];

const einheit = (date, splitId) => ({ id: `w-${date}-${splitId}`, date, splitId, splitName: PLAN.find((p) => p.id === splitId)?.name || splitId, isRestDay: false, entries: [{ sets: [] }] });
const marke = (date, splitId, skipKind) => ({ id: `m-${date}`, date, splitId, splitName: splitId, isRestDay: true, ...(skipKind ? { skipKind } : {}), entries: [] });

// November 2026: der 2., 9., 16., 23., 30. sind Montage
const VOLL = [einheit('2026-11-02', 'push'), einheit('2026-11-03', 'pull'), einheit('2026-11-05', 'beine')];
const art = (sessions, date, today = '2026-11-20', splits = PLAN) => dayStatus({ date, splits, sessions, today }).kind;
const monat = (sessions, today = '2026-11-20', m = 10, year = 2026, splits = PLAN) => monthOverview({ year, month: m, splits, sessions, today });
const zelle = (cal, date) => cal.cells.find((c) => c.date === date);
const train = (sessions, date, today = '2026-11-20', draft = null, splits = PLAN) => trainingDay({ date, splits, sessions, today, draft });

describe('Offen und Pausen', () => {
  test('nur verpasste geplante Trainings sind offen', () => {
    const cal = monat(VOLL);
    // Verpasst bis zum 19.11.: 9., 10., 12., 16., 17., 19. (der 1.11. liegt vor dem ersten Eintrag)
    assert.deepEqual(cal.cells.filter((c) => c.kind === 'missed').map((c) => c.day), [9, 10, 12, 16, 17, 19]);
    assert.equal(cal.done, 3);
    assert.equal(cal.workouts, 3);
    assert.equal(cal.missed, 6);
    assert.equal(cal.rate, 33);                         // 3 von 9
    assert.equal(zelle(cal, '2026-11-01').kind, 'none');
    assert.equal(zelle(cal, '2026-11-04').kind, 'rest');
    assert.equal(zelle(cal, '2026-11-20').kind, 'rest', 'heute ist Freitag, Pause');
    assert.equal(zelle(cal, '2026-11-21').kind, 'future');
    assert.equal(zelle(cal, '2026-11-23').kind, 'future');
    // Pausen 4., 6., 7., 8., 11., 13., 14., 15., 18., 20.
    assert.equal(cal.rest, 10);
    assert.equal(cal.offset, 6);                        // der 1.11.2026 ist ein Sonntag
    assert.equal(cal.cells.length, 30);
    assert.equal(zelle(cal, '2026-11-02').label, 'Push');
  });
  test('heute noch offen zählt nicht als verpasst', () => {
    const cal = monat(VOLL, '2026-11-09');
    assert.equal(zelle(cal, '2026-11-09').kind, 'none');
    assert.equal(cal.missed, 0);
    assert.equal(cal.rate, 100);
  });
  test('Plan ohne feste Wochentage: nichts ist verpasst', () => {
    const frei = [tag('a', 'Ganzkörper A'), tag('b', 'Ganzkörper B')];
    const cal = monat([einheit('2026-11-02', 'a')], '2026-11-20', 10, 2026, frei);
    assert.equal(cal.missed, 0);
    assert.equal(cal.rate, 100);
    assert.equal(train([], '2026-11-20', '2026-11-20', null, frei), false);
  });
  test('leerer Verlauf und Tage vor dem ersten Eintrag', () => {
    const leer = monat([]);
    assert.equal(leer.missed + leer.done + leer.rest, 0);
    assert.equal(leer.rate, null);
    assert.ok(leer.cells.every((c) => c.kind === (c.day > 20 ? 'future' : 'none')));
    const spaet = monat([einheit('2026-11-10', 'pull')]);
    assert.equal(zelle(spaet, '2026-11-09').kind, 'none');
    assert.equal(zelle(spaet, '2026-11-17').kind, 'missed');
  });
  test('neu angelegter Plan-Tag ist rückwirkend nicht verpasst', () => {
    const neu = tag(`day_${new Date(2026, 10, 14, 12).getTime().toString(36)}_abcde`, 'Freitag – Arme');
    const splits = [...PLAN.slice(0, 4), neu];
    assert.equal(art(VOLL, '2026-11-13', '2026-11-25', splits), 'fresh');
    assert.equal(art(VOLL, '2026-11-20', '2026-11-25', splits), 'open');
  });
});

describe('Nachgeholt und vorgezogen', () => {
  test('nachgeholt in derselben Woche, jede Einheit zählt nur einmal', () => {
    const s = [...VOLL, einheit('2026-11-11', 'push')];
    const st = dayStatus({ date: '2026-11-09', splits: PLAN, sessions: s, today: '2026-11-20' });
    assert.deepEqual([st.kind, st.by], ['madeup', '2026-11-11']);
    assert.equal(art(s, '2026-11-16'), 'open');
    const cal = monat(s);
    assert.equal(cal.done, 4);
    assert.equal(cal.madeup, 1);
    assert.equal(cal.missed, 5);
    assert.equal(zelle(cal, '2026-11-09').by, '2026-11-11');
  });
  test('über die Wochengrenze höchstens sieben Tage', () => {
    // Donnerstag 12.11. fiel aus, Beine erst am Mittwoch 18.11. (6 Tage): nachgeholt
    const mi = [...VOLL, einheit('2026-11-18', 'beine')];
    assert.equal(art(mi, '2026-11-12', '2026-11-19'), 'madeup');
    // Bleibt der 19.11. dann leer, war die Einheit für ihn vorgezogen (eigene Woche zuerst) und der 12. ist offen
    assert.deepEqual([art(mi, '2026-11-12'), art(mi, '2026-11-19')], ['open', 'madeup']);
    // Nur die Freitagseinheit 27.11. danach: 8 Tage nach dem 19.11. zählt nicht mehr für ihn
    const s = [...VOLL, einheit('2026-11-27', 'beine')];
    assert.equal(art(s, '2026-11-19', '2026-11-30'), 'open');
    assert.equal(art(s, '2026-11-26', '2026-11-30'), 'madeup', 'sie gehört zur eigenen Woche');
  });
  test('vorgezogen: gilt erst als erledigt, wenn der Plan-Tag vorbei ist', () => {
    const s = [...VOLL, einheit('2026-11-08', 'push')];        // Sonntag für Montag, 9.11.
    assert.equal(art(s, '2026-11-09', '2026-11-09'), 'planned');
    assert.equal(art(s, '2026-11-09', '2026-11-10'), 'madeup');
    assert.equal(train(s, '2026-11-09', '2026-11-09'), true, 'am Plan-Tag selbst noch Trainingstag');
    assert.equal(train(s, '2026-11-09', '2026-11-10'), false, 'rückblickend Ruhetag');
    assert.equal(train(s, '2026-11-08', '2026-11-10'), true, 'wirklich trainiert');
  });
  test('nachgeholt schlägt Skip, Skip ohne Nachholen zählt gegen die Quote, Krank nicht', () => {
    assert.equal(art([...VOLL, marke('2026-11-09', 'push', 'skip'), einheit('2026-11-13', 'push')], '2026-11-09'), 'madeup');
    const cal = monat([...VOLL, marke('2026-11-09', 'push', 'skip'), marke('2026-11-10', 'pull', 'sick')], '2026-11-11');
    assert.equal(zelle(cal, '2026-11-09').kind, 'skip');
    assert.equal(zelle(cal, '2026-11-10').kind, 'sick');
    assert.deepEqual([cal.skipped, cal.sick, cal.missed, cal.done], [1, 1, 0, 3]);
    assert.equal(cal.rate, 75);                         // 3 von 4
  });
  test('etwas anderes trainiert: der Tag gilt als trainiert, „Offen“ zählt nur Tage mit Punkt', () => {
    const s = [...VOLL, einheit('2026-11-09', 'push'), einheit('2026-11-10', 'push')];
    const cal = monat(s, '2026-11-11');
    assert.equal(zelle(cal, '2026-11-10').kind, 'workout');
    assert.equal(zelle(cal, '2026-11-10').missedBeside, 'Pull');
    assert.deepEqual(cal.missedBeside, [{ date: '2026-11-10', name: 'Pull' }]);
    assert.equal(cal.missed, 0);
    assert.equal(cal.rate, 100);                        // 5 von 5
  });
  test('mehrere Einheiten am Tag: ein Trainingstag, Training gewinnt über Markierung', () => {
    const s = [...VOLL, einheit('2026-11-09', 'push'), einheit('2026-11-09', 'pull'), marke('2026-11-09', 'push', 'skip')];
    const cal = monat(s, '2026-11-11');
    assert.equal(zelle(cal, '2026-11-09').kind, 'workout');
    assert.equal(cal.done, 4);
    assert.equal(cal.skipped, 0);
    // Die zweite Einheit (Pull) am Montag war Pull vom Dienstag vorgezogen
    assert.equal(art(s, '2026-11-10', '2026-11-11'), 'madeup');
  });
});

describe('Altes Abhaken', () => {
  test('abgehakter Pausentag und ohne Sätze abgehakter Trainingstag sind nicht offen', () => {
    const cal = monat([...VOLL, marke('2026-11-04', 'p1'), marke('2026-11-09', 'push')], '2026-11-10');
    assert.equal(zelle(cal, '2026-11-04').kind, 'rest');
    assert.equal(zelle(cal, '2026-11-09').kind, 'rest');
    assert.equal(cal.missed, 0);
    assert.equal(cal.done, 3);
    assert.equal(cal.rate, 100);
  });
});

describe('Trainingstag oder Ruhetag', () => {
  test('Pause, Skip und Krank sind Ruhetag, der Plan gilt heute und künftig', () => {
    assert.equal(train(VOLL, '2026-11-20'), false, 'Pausentag laut Plan');
    assert.equal(train(VOLL, '2026-11-21'), false);
    assert.equal(train(VOLL, '2026-11-23'), true);
    assert.equal(train(VOLL, '2026-11-16'), false, 'vergangen ohne Einheit');
    assert.equal(train([marke('2026-11-23', 'push', 'skip')], '2026-11-23', '2026-11-23'), false);
    assert.equal(train([marke('2026-11-23', 'push', 'sick')], '2026-11-23', '2026-11-23'), false);
    assert.equal(train([marke('2026-11-23', 'push')], '2026-11-23', '2026-11-23'), false);
  });
  test('wirklich trainiert ist Trainingstag, auch am Pausentag und schon im Entwurf', () => {
    assert.equal(train([einheit('2026-11-20', 'push')], '2026-11-20'), true);
    const entwurf = { date: '2026-11-20', entries: [{ sets: [{ completed: true }] }] };
    assert.equal(train([], '2026-11-20', '2026-11-20', entwurf), true);
    assert.equal(train([], '2026-11-20', '2026-11-20', { date: '2026-11-20', entries: [{ sets: [{ completed: false }] }] }), false);
  });
});

describe('Datumsgrenzen', () => {
  test('Monats- und Jahreswechsel: nachgeholt im neuen Jahr', () => {
    // Do, 31.12.2026 fiel aus, Beine am Sa, 2.1.2027
    const s = [einheit('2026-12-24', 'beine'), einheit('2027-01-02', 'beine')];
    const dez = monat(s, '2027-01-03', 11);
    assert.equal(zelle(dez, '2026-12-31').kind, 'madeup');
    assert.equal(zelle(dez, '2026-12-31').by, '2027-01-02');
    assert.equal(dez.cells.length, 31);
    const jan = monat(s, '2027-01-03', 0, 2027);
    assert.equal(jan.offset, 4);                        // der 1.1.2027 ist ein Freitag
    assert.equal(zelle(jan, '2027-01-02').kind, 'workout');
    assert.equal(jan.done, 1);
    assert.equal(jan.missed, 0);
  });
  test('Zeitumstellung: kein Tag doppelt oder verloren', () => {
    // 29.3.2026 und 25.10.2026 sind Sonntage mit Zeitumstellung
    for (const [m, tage] of [[2, 31], [9, 31]]) {
      const cal = monat([einheit('2026-03-02', 'push')], '2026-12-01', m);
      assert.equal(new Set(cal.cells.map((c) => c.date)).size, tage);
    }
    assert.equal(art([einheit('2026-03-23', 'push'), einheit('2026-03-29', 'pull')], '2026-03-24', '2026-04-01'), 'madeup');
    assert.equal(art([einheit('2026-10-19', 'push'), einheit('2026-10-26', 'pull')], '2026-10-20', '2026-10-28'), 'open', 'Montag 26. gehört zum 27.');
  });
  test('sessionsOn und firstLog von außen ergeben dasselbe', () => {
    const on = (iso) => VOLL.filter((s) => s.date === iso);
    const a = monthOverview({ year: 2026, month: 10, splits: PLAN, sessions: VOLL, today: '2026-11-20', firstLog: '2026-11-02', sessionsOn: on });
    assert.deepEqual(a, monat(VOLL));
    assert.equal(planCalendar({ splits: PLAN, sessions: VOLL, today: '2026-11-20' }).plannedOn('2026-11-04'), null);
  });
});
