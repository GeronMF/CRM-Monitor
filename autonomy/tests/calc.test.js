// Автотести розрахункової моделі. Запуск: node --test autonomy/tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Calc = require('../app/app.js');

const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} ${a} ≉ ${b}`);
const base = () => Calc.defaultState();
const only = (st, ids) => st.devices.map((d) => Object.assign({}, d, { enabled: ids.includes(d.id) }));

test('значения по умолчанию соответствуют ТЗ', () => {
  const s = base().system;
  assert.deepEqual(s, { capacityKWh: 5, inverterW: 5000, socPct: 100, reservePct: 10, efficiencyPct: 91, idleW: 30 });
  const st = base();
  const dw = st.devices.find((d) => d.id === 'dishwasher');
  assert.equal(dw.cycleWh, 1100); assert.equal(dw.peakW, 2200); assert.equal(dw.durationMin, 150);
  assert.ok(!st.devices.some((d) => /чайник|бойлер|микроволн/i.test(d.name)));
});

test('доступная энергия E = C × max(0, SOC − Reserve)/100', () => {
  const st = base();
  near(Calc.simulate(st.system, st.devices).usableWh, 4500);
  st.system.socPct = 10; assert.equal(Calc.simulate(st.system, st.devices).usableWh, 0);
  st.system.socPct = 5;  assert.equal(Calc.simulate(st.system, st.devices).usableWh, 0);
  st.system.socPct = 55; near(Calc.simulate(st.system, st.devices).usableWh, 2250);
});

test('все приборы: ручной расчёт по интервалам', () => {
  const st = base();
  const sim = Calc.simulate(st.system, st.devices);
  const constW = 60 + 100 + 50 + 15 + 8 + 100 + 20 + 65 + 45; // 463
  const dwW = 1100 / 2.5; // 440 — средняя мощность цикла, а не 2200
  const p1 = (constW + dwW) / 0.91 + 30;
  const p2 = constW / 0.91 + 30;
  const e1 = p1 * 2.5;
  const expected = 2.5 + (4500 - e1) / p2;
  near(sim.runtimeH, expected, 1e-9, 'runtime');
  near(sim.runtimeH, 6.1083, 1e-3);
  near(sim.loadNowW, constW + dwW);
  near(sim.battNowW, p1);
  near(sim.firstHourWh, p1, 1e-9, 'за час');
  const c = sim.cycles[0];
  assert.ok(c.completes);
  near(c.remainingWh, 4500 - e1, 1e-9);
  // пик: сумма пиковых одновременно работающих
  const peak = 600 + 150 + 60 + 20 + 12 + 200 + 40 + 100 + 70 + 2200;
  assert.equal(sim.peakMaxW, peak);
  assert.equal(Calc.fmtDur(sim.runtimeH), '6 ч 06 мин');
});

test('без посудомойки — простая формула E / (P/η + Pхх)', () => {
  const st = base();
  const devs = st.devices.map((d) => Object.assign({}, d, { enabled: d.id !== 'dishwasher' }));
  const sim = Calc.simulate(st.system, devs);
  near(sim.runtimeH, 4500 / (463 / 0.91 + 30), 1e-9);
  assert.equal(sim.cycles.length, 0);
});

test('нехватка заряда на полный цикл посудомойки', () => {
  const st = base();
  st.system.socPct = 30; // E = 1000 Вт·ч
  const sim = Calc.simulate(st.system, st.devices);
  const p1 = (463 + 440) / 0.91 + 30;
  near(sim.runtimeH, 1000 / p1, 1e-9);
  assert.ok(sim.runtimeH < 2.5);
  const c = sim.cycles[0];
  assert.equal(c.completes, false);
  near(c.deficitWh, p1 * 2.5 - 1000, 1e-9);
  const a = Calc.assess(st.system, sim, Object.assign({ hypothetical: false }, c));
  assert.ok(a.some((x) => /мойк/.test(x.title)));
});

test('отложенный старт цикла и ограниченная длительность прибора', () => {
  const st = base();
  const devs = only(st, ['tv', 'dishwasher']).map((d) => {
    if (d.id === 'dishwasher') return Object.assign(d, { startMin: 60 });
    if (d.id === 'tv') return Object.assign(d, { durationMin: 120 });
    return d;
  });
  const sim = Calc.simulate(st.system, devs);
  // интервалы: [0,1) ТВ; [1,2) ТВ+ПММ; [2,3.5) ПММ; [3.5,∞) только холостой ход
  const e = (100 / 0.91 + 30) * 1 + ((100 + 440) / 0.91 + 30) * 1 + (440 / 0.91 + 30) * 1.5;
  near(sim.runtimeH, 3.5 + (4500 - e) / 30, 1e-9);
  near(sim.firstHourWh, 100 / 0.91 + 30, 1e-9);
  assert.equal(sim.loadNowW, 100);
  assert.equal(sim.peakMaxW, 150 + 2200);
});

test('холостой ход учитывается один раз, КПД — к сумме', () => {
  const st = base();
  const sim = Calc.simulate(st.system, only(st, ['tv', 'led', 'router']));
  near(sim.battNowW, (100 + 50 + 15) / 0.91 + 30, 1e-9);
});

test('пограничные значения', () => {
  const st = base();
  // всё выключено → только холостой ход
  let sim = Calc.simulate(st.system, only(st, []));
  near(sim.runtimeH, 4500 / 30, 1e-9);
  // всё выключено и холостой ход 0 → бесконечно
  sim = Calc.simulate(Object.assign({}, st.system, { idleW: 0 }), only(st, []));
  assert.equal(sim.runtimeH, Infinity);
  assert.equal(Calc.fmtUntil(Infinity), 'Расход отсутствует');
  // SOC ниже резерва → 0 и предупреждение
  sim = Calc.simulate(Object.assign({}, st.system, { socPct: 5 }), st.devices);
  assert.equal(sim.runtimeH, 0);
  assert.ok(Calc.assess(Object.assign({}, st.system, { socPct: 5 }), sim, null).some((a) => a.level === 'danger'));
  // КПД 100%
  sim = Calc.simulate(Object.assign({}, st.system, { efficiencyPct: 100, idleW: 0 }), only(st, ['tv']));
  near(sim.runtimeH, 45, 1e-9);
  // цикл с нулевой энергией не ломает расчёт
  const devs = only(st, ['dishwasher']).map((d) => Object.assign(d, { cycleWh: 0 }));
  sim = Calc.simulate(st.system, devs);
  near(sim.runtimeH, 150, 1e-9);
  // огромная ёмкость
  sim = Calc.simulate(Object.assign({}, st.system, { capacityKWh: 1000 }), only(st, ['router']));
  assert.ok(Number.isFinite(sim.runtimeH) && sim.runtimeH > 1000);
  assert.match(Calc.fmtDur(sim.runtimeH), /д/);
});

test('перегрузка: средняя vs пиковая', () => {
  const st = base();
  let sys = Object.assign({}, st.system, { inverterW: 3000 });
  let sim = Calc.simulate(sys, st.devices);
  let a = Calc.assess(sys, sim, null);
  assert.ok(a.some((x) => x.title === 'Возможна перегрузка'));
  assert.ok(!a.some((x) => x.title === 'Перегрузка инвертора'));
  sys = Object.assign({}, st.system, { inverterW: 500 });
  sim = Calc.simulate(sys, st.devices);
  a = Calc.assess(sys, sim, null);
  assert.ok(a.some((x) => x.title === 'Перегрузка инвертора'));
  // после окончания цикла пик посудомойки не учитывается, если заряд кончился раньше её старта
  const devs = st.devices.map((d) => (d.id === 'dishwasher' ? Object.assign({}, d, { startMin: 6000 }) : d));
  sim = Calc.simulate(st.system, devs);
  assert.ok(sim.runtimeH < 100);
  assert.equal(sim.peakMaxW, 600 + 150 + 60 + 20 + 12 + 200 + 40 + 100 + 70);
});

test('прогноз мойки, если посудомойка выключена', () => {
  const st = base();
  const devs = st.devices.map((d) => Object.assign({}, d, { enabled: d.id === 'fridge' }));
  const f = Calc.cycleForecast(st.system, devs, 'dishwasher');
  assert.ok(f.hypothetical);
  near(f.remainingWh, 4500 - ((60 + 440) / 0.91 + 30) * 2.5, 1e-9);
});

test('нормализация повреждённых данных', () => {
  const st = Calc.normalizeState({
    system: { capacityKWh: '7,5', socPct: 150, reservePct: -3, efficiencyPct: 'abc', inverterW: null },
    devices: [{ id: 'x', name: '  Тест  ', avgW: -5, mode: 'weird', enabled: true }, null, { id: 'x', name: 'Дубль' }],
    scenarios: [{ id: 's1', name: 'S', on: ['x', 'ghost'] }],
    theme: 'neon'
  });
  assert.equal(st.system.capacityKWh, 7.5);
  assert.equal(st.system.socPct, 100);
  assert.equal(st.system.reservePct, 0);
  assert.equal(st.system.efficiencyPct, 91);
  assert.equal(st.system.inverterW, 5000);
  assert.equal(st.devices.length, 2);
  assert.notEqual(st.devices[0].id, st.devices[1].id);
  assert.equal(st.devices[0].name, 'Тест');
  assert.equal(st.devices[0].avgW, 0);
  assert.equal(st.devices[0].mode, 'constant');
  assert.deepEqual(st.scenarios.find((s) => s.id === 's1').on, ['x']);
  assert.ok(st.scenarios.some((s) => s.all));
  assert.equal(st.theme, 'auto');
  assert.deepEqual(Calc.normalizeState(null), Calc.defaultState());
});

test('формат длительности', () => {
  assert.equal(Calc.fmtDur(0), '0 мин');
  assert.equal(Calc.fmtDur(0.75), '45 мин');
  assert.equal(Calc.fmtDur(1), '1 ч 00 мин');
  assert.equal(Calc.fmtDur(1.999), '1 ч 59 мин');
  assert.equal(Calc.fmtDur(50), '2 д 2 ч');
});
