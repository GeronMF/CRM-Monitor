/* «Автономность» — расчёт времени автономной работы от аккумулятора и инвертора.
 * Vanilla JS, без зависимостей и сборки. Расчётное ядро (Calc) — чистые функции,
 * которые также подключаются в Node для автотестов (tests/calc.test.js). */
(function () {
  'use strict';

  const APP_VERSION = '1.0.0';
  const STORAGE_KEY = 'avtonomnost.state.v1';

  /* ====================================================================
   * Значения по умолчанию
   * ==================================================================== */

  const SYSTEM_FIELDS = [
    { key: 'capacityKWh',   label: 'Ёмкость аккумулятора', hint: 'Полная ёмкость',            unit: 'кВт·ч', min: 0.1, max: 1000,   dec: 2, def: 5 },
    { key: 'inverterW',     label: 'Мощность инвертора',   hint: 'Номинальная (длительная)',  unit: 'Вт',    min: 100, max: 100000, dec: 0, def: 5000 },
    { key: 'socPct',        label: 'Текущий заряд',        hint: 'SOC по данным BMS',         unit: '%',     min: 0,   max: 100,    dec: 0, def: 100 },
    { key: 'reservePct',    label: 'Минимальный резерв',   hint: 'Ниже не разряжать',         unit: '%',     min: 0,   max: 95,     dec: 0, def: 10 },
    { key: 'efficiencyPct', label: 'КПД инвертора',        hint: 'Преобразование в 230 В',    unit: '%',     min: 50,  max: 100,    dec: 1, def: 91 },
    { key: 'idleW',         label: 'Собственное потребление', hint: 'Холостой ход, со стороны АКБ', unit: 'Вт', min: 0, max: 1000, dec: 0, def: 30 }
  ];

  const LIMITS = {
    avgW: [0, 100000], peakW: [0, 100000], cycleWh: [0, 100000],
    durationMin: [0, 10080], startMin: [0, 10080]
  };

  const MODES = {
    constant: { label: 'Постоянное', hint: 'Работает непрерывно со средней мощностью. Можно ограничить длительность.' },
    periodic: { label: 'Периодическое', hint: 'Включается циклами (компрессор, зарядка). Укажите среднюю мощность с учётом пауз, а пиковую — пусковую.' },
    cycle:    { label: 'Цикл', hint: 'Отдельный цикл работы: энергия за цикл и длительность. Средняя мощность цикла = энергия ÷ время.' }
  };

  const DEVICE_ICONS = ['fridge', 'tv', 'bulb', 'wifi', 'camera', 'desktop', 'phone', 'laptop', 'monitor', 'dishwasher',
    'washer', 'kettle', 'microwave', 'boiler', 'heater', 'fan', 'pump', 'flame', 'speaker', 'game', 'plug'];

  function defaultDevices() {
    const d = (id, name, icon, mode, avgW, peakW, extra) => Object.assign({
      id, name, icon, mode, avgW, peakW, durationMin: 0, startMin: 0, cycleWh: 0, note: '', enabled: true
    }, extra || {});
    return [
      d('fridge',  'Холодильник',            'fridge',  'periodic', 60,  600),
      d('tv',      'Телевизор',              'tv',      'constant', 100, 150),
      d('led',     'LED-освещение',          'bulb',    'constant', 50,  60),
      d('router',  'Wi-Fi роутер',           'wifi',    'constant', 15,  20),
      d('camera',  'Камера видеонаблюдения', 'camera',  'constant', 8,   12),
      d('imac',    'iMac',                   'desktop', 'constant', 100, 200),
      d('phones',  'Зарядка телефонов',      'phone',   'periodic', 20,  40),
      d('laptop',  'Ноутбук',                'laptop',  'constant', 65,  100),
      d('monitor', 'Монитор 30–32 дюйма',    'monitor', 'constant', 45,  70),
      d('dishwasher', 'Посудомойка Whirlpool', 'dishwasher', 'cycle', 440, 2200,
        { cycleWh: 1100, durationMin: 150, note: 'Программа 6th Sense' })
    ];
  }

  function defaultScenarios() {
    return [
      { id: 'all',     name: 'Все приборы',           builtIn: true, all: true, on: [] },
      { id: 'work',    name: 'Рабочий режим',         builtIn: true, on: ['fridge', 'led', 'router', 'camera', 'imac', 'monitor', 'phones'] },
      { id: 'evening', name: 'Вечерний режим',        builtIn: true, on: ['fridge', 'tv', 'led', 'router', 'camera', 'phones'] },
      { id: 'night',   name: 'Ночной режим',          builtIn: true, on: ['fridge', 'router', 'camera', 'phones'] },
      { id: 'eco',     name: 'Максимальная экономия', builtIn: true, on: ['fridge', 'router', 'camera'] },
      { id: 'dishes',  name: 'Мойка посуды',          builtIn: true, on: ['fridge', 'led', 'router', 'camera', 'dishwasher'] }
    ];
  }

  // Шаблоны для быстрого добавления (по умолчанию в список не входят)
  const TEMPLATES = [
    { name: 'Электрочайник', icon: 'kettle', mode: 'cycle', avgW: 2000, peakW: 2200, cycleWh: 110, durationMin: 4 },
    { name: 'Микроволновая печь', icon: 'microwave', mode: 'cycle', avgW: 1200, peakW: 1500, cycleWh: 100, durationMin: 5 },
    { name: 'Бойлер', icon: 'boiler', mode: 'cycle', avgW: 2000, peakW: 2000, cycleWh: 2000, durationMin: 60 },
    { name: 'Газовый котёл', icon: 'flame', mode: 'periodic', avgW: 80, peakW: 150 },
    { name: 'Стиральная машина', icon: 'washer', mode: 'cycle', avgW: 500, peakW: 2100, cycleWh: 900, durationMin: 120 },
    { name: 'Вентилятор', icon: 'fan', mode: 'constant', avgW: 40, peakW: 50 },
    { name: 'Насос', icon: 'pump', mode: 'periodic', avgW: 100, peakW: 900 },
    { name: 'Обогреватель', icon: 'heater', mode: 'constant', avgW: 1000, peakW: 1000 },
    { name: 'Игровая приставка', icon: 'game', mode: 'constant', avgW: 150, peakW: 220 }
  ];

  function defaultSystem() {
    const s = {};
    SYSTEM_FIELDS.forEach((f) => { s[f.key] = f.def; });
    return s;
  }

  function defaultState() {
    const devices = defaultDevices();
    return {
      v: 1,
      system: defaultSystem(),
      devices,
      scenarios: defaultScenarios(),
      customOn: devices.filter((d) => d.enabled).map((d) => d.id),
      theme: 'auto',
      ui: { tab: 'home', installDismissed: false }
    };
  }

  /* ====================================================================
   * Нормализация и проверка данных (localStorage, импорт)
   * ==================================================================== */

  function num(v, min, max, def) {
    if (typeof v !== 'number' && typeof v !== 'string') return def;
    const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v;
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  }
  function str(v, max, def) {
    if (typeof v !== 'string') return def;
    const s = v.replace(/\s+/g, ' ').trim().slice(0, max);
    return s || def;
  }
  function uid() { return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function normalizeDevice(x) {
    if (!x || typeof x !== 'object') return null;
    const mode = MODES[x.mode] ? x.mode : 'constant';
    const dev = {
      id: str(x.id, 40, uid()),
      name: str(x.name, 40, 'Прибор'),
      icon: DEVICE_ICONS.includes(x.icon) ? x.icon : 'plug',
      mode,
      avgW: num(x.avgW, LIMITS.avgW[0], LIMITS.avgW[1], 0),
      peakW: num(x.peakW, LIMITS.peakW[0], LIMITS.peakW[1], 0),
      durationMin: num(x.durationMin, LIMITS.durationMin[0], LIMITS.durationMin[1], 0),
      startMin: num(x.startMin, LIMITS.startMin[0], LIMITS.startMin[1], 0),
      cycleWh: num(x.cycleWh, LIMITS.cycleWh[0], LIMITS.cycleWh[1], 0),
      note: str(x.note, 60, ''),
      enabled: x.enabled === true
    };
    if (mode === 'cycle' && dev.durationMin < 1) dev.durationMin = 1;
    return dev;
  }

  function normalizeState(raw) {
    const def = defaultState();
    if (!raw || typeof raw !== 'object') return def;
    const st = { v: 1 };

    const sys = raw.system && typeof raw.system === 'object' ? raw.system : {};
    st.system = {};
    SYSTEM_FIELDS.forEach((f) => { st.system[f.key] = num(sys[f.key], f.min, f.max, f.def); });

    if (Array.isArray(raw.devices)) {
      const seen = new Set();
      st.devices = raw.devices.map(normalizeDevice).filter((d) => {
        if (!d) return false;
        if (seen.has(d.id)) d.id = uid();
        seen.add(d.id);
        return true;
      }).slice(0, 100);
    } else {
      st.devices = def.devices;
    }
    const ids = new Set(st.devices.map((d) => d.id));

    if (Array.isArray(raw.scenarios)) {
      const seen = new Set();
      st.scenarios = raw.scenarios.filter((s) => s && typeof s === 'object').map((s) => ({
        id: str(s.id, 40, 's' + uid()),
        name: str(s.name, 40, 'Сценарий'),
        builtIn: s.builtIn === true,
        all: s.all === true,
        on: Array.isArray(s.on) ? s.on.filter((id) => typeof id === 'string' && ids.has(id)) : []
      })).filter((s) => !seen.has(s.id) && seen.add(s.id)).slice(0, 50);
      if (!st.scenarios.some((s) => s.all)) st.scenarios.unshift(def.scenarios[0]);
    } else {
      st.scenarios = def.scenarios.map((s) => Object.assign({}, s, { on: s.on.filter((id) => ids.has(id)) }));
    }

    st.customOn = Array.isArray(raw.customOn) ? raw.customOn.filter((id) => ids.has(id)) : st.devices.filter((d) => d.enabled).map((d) => d.id);
    st.theme = ['auto', 'light', 'dark'].includes(raw.theme) ? raw.theme : 'auto';
    const ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
    st.ui = {
      tab: ['home', 'devices', 'scenarios', 'settings'].includes(ui.tab) ? ui.tab : 'home',
      installDismissed: ui.installDismissed === true
    };
    return st;
  }

  /* ====================================================================
   * Расчётное ядро
   * ==================================================================== */

  /** Временной профиль прибора: интервал работы [start, end) в часах и мощности (AC-сторона). */
  function schedule(d) {
    if (d.mode === 'cycle') {
      const durH = Math.max(1, d.durationMin) / 60;
      const start = Math.max(0, d.startMin) / 60;
      const avgW = Math.max(0, d.cycleWh) / durH; // средняя мощность цикла, а не пиковая
      return { start, end: start + durH, avgW, peakW: Math.max(d.peakW, avgW) };
    }
    const end = d.durationMin > 0 ? d.durationMin / 60 : Infinity;
    return { start: 0, end, avgW: Math.max(0, d.avgW), peakW: Math.max(d.peakW, d.avgW) };
  }

  /** Средняя мощность прибора для отображения. */
  function deviceAvgW(d) { return schedule(d).avgW; }

  /**
   * Пошаговая (интервальная) модель разряда.
   * 1) E = C·max(0, SOC − Reserve)/100 — доступная энергия до резерва, Вт·ч.
   * 2) Время делится на интервалы по моментам включения/окончания приборов.
   * 3) На каждом интервале: P_бат = P_нагр / КПД + P_хх. Потери КПД применяются
   *    один раз к суммарной нагрузке, собственное потребление — один раз (не на прибор).
   * 4) Энергия вычитается интервал за интервалом; если её не хватает внутри интервала,
   *    момент исчерпания находится линейно внутри него.
   */
  function simulate(system, devices) {
    const capWh = Math.max(0, system.capacityKWh) * 1000;
    const usableWh = capWh * Math.max(0, system.socPct - system.reservePct) / 100;
    const eff = Math.min(1, Math.max(0.01, system.efficiencyPct / 100));
    const idleW = Math.max(0, system.idleW);

    const items = devices.filter((d) => d.enabled).map((d) => Object.assign({ d }, schedule(d)));

    const tset = new Set([0]);
    items.forEach((it) => {
      if (Number.isFinite(it.start)) tset.add(it.start);
      if (Number.isFinite(it.end)) tset.add(it.end);
    });
    const times = Array.from(tset).sort((a, b) => a - b);
    const segments = times.map((a, i) => {
      const b = i + 1 < times.length ? times[i + 1] : Infinity;
      let loadW = 0, peakW = 0, count = 0;
      for (const it of items) {
        if (it.start <= a && it.end > a) { loadW += it.avgW; peakW += it.peakW; count++; }
      }
      return { a, b, loadW, peakW, count, battW: loadW / eff + idleW };
    });

    let rem = usableWh;
    let runtimeH = Infinity;
    const curve = [[0, usableWh]];
    for (const s of segments) {
      if (s.b === Infinity) {
        if (s.battW > 0) { runtimeH = s.a + rem / s.battW; curve.push([runtimeH, 0]); }
        else curve.push([s.a + 24, rem]);
        break;
      }
      const need = s.battW * (s.b - s.a);
      if (s.battW > 0 && need >= rem) {
        runtimeH = s.a + rem / s.battW;
        curve.push([runtimeH, 0]);
        rem = 0;
        break;
      }
      rem -= need;
      curve.push([s.b, rem]);
    }

    const energyBetween = (t0, t1) => {
      let e = 0;
      for (const s of segments) {
        const lo = Math.max(t0, s.a), hi = Math.min(t1, s.b);
        if (hi > lo) e += s.battW * (hi - lo);
      }
      return e;
    };

    // Нагрузка учитывается только на интервалах, которые начинаются до исчерпания заряда
    const relevant = segments.filter((s, i) => i === 0 || s.a < runtimeH);
    const peakMaxW = Math.max.apply(null, relevant.map((s) => s.peakW));
    const avgMaxW = Math.max.apply(null, relevant.map((s) => s.loadW));

    const cycles = items.filter((it) => it.d.mode === 'cycle').map((it) => {
      const remainingWh = usableWh - energyBetween(0, it.end);
      return {
        id: it.d.id, name: it.d.name, startH: it.start, endH: it.end,
        remainingWh, completes: remainingWh >= -1e-9, deficitWh: Math.max(0, -remainingWh)
      };
    });

    const s0 = segments[0];
    return {
      capWh, usableWh, eff, idleW,
      runtimeH,
      loadNowW: s0.loadW,
      battNowW: s0.battW,
      peakNowW: s0.peakW,
      peakMaxW, avgMaxW,
      firstHourWh: energyBetween(0, 1),
      activeCount: items.length,
      segments, cycles, curve,
      energyBetween
    };
  }

  /** Прогноз для цикла прибора (посудомойки): если он выключен — «если запустить сейчас». */
  function cycleForecast(system, devices, deviceId) {
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) return null;
    let list = devices, hypothetical = false;
    if (!dev.enabled) {
      hypothetical = true;
      list = devices.map((d) => (d.id === deviceId ? Object.assign({}, d, { enabled: true, startMin: 0 }) : d));
    }
    const sim = simulate(system, list);
    const c = sim.cycles.find((x) => x.id === deviceId);
    return c ? Object.assign({ hypothetical, runtimeH: sim.runtimeH }, c) : null;
  }

  function assess(system, sim, cycleInfo) {
    const alerts = [];
    const inv = system.inverterW;
    if (sim.usableWh <= 0) {
      alerts.push({ level: 'danger', title: 'Нет доступной энергии', text: `Заряд ${fmtInt(system.socPct)}% не выше резерва ${fmtInt(system.reservePct)}%.` });
    }
    if (sim.avgMaxW > inv) {
      alerts.push({ level: 'danger', title: 'Перегрузка инвертора', text: `Средняя нагрузка до ${fmtW(sim.avgMaxW)} при номинале ${fmtW(inv)}. Инвертор может отключиться — уменьшите нагрузку.` });
    } else if (sim.peakMaxW > inv) {
      alerts.push({ level: 'warn', title: 'Возможна перегрузка', text: `Пиковая нагрузка до ${fmtW(sim.peakMaxW)} превышает номинал ${fmtW(inv)}. Не включайте мощные приборы одновременно.` });
    } else if (sim.peakMaxW > inv * 0.8) {
      alerts.push({ level: 'info', title: 'Пик близок к пределу', text: `Пиковая нагрузка — ${fmtInt(sim.peakMaxW / inv * 100)}% номинала инвертора.` });
    }
    if (cycleInfo && !cycleInfo.hypothetical && !cycleInfo.completes && sim.usableWh > 0) {
      alerts.push({ level: 'warn', title: 'Не хватит на полный цикл мойки', text: `Заряд закончится через ${fmtDur(sim.runtimeH)}, до конца цикла не хватит ${fmtKWh(cycleInfo.deficitWh)}.` });
    }
    if (sim.usableWh > 0 && Number.isFinite(sim.runtimeH) && sim.runtimeH < 1) {
      alerts.push({ level: 'warn', title: 'Менее часа работы', text: 'Отключите необязательные приборы.' });
    }
    return alerts;
  }

  /* ====================================================================
   * Форматирование
   * ==================================================================== */

  const NF0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const NF1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  const NF2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function fmtInt(v) { return NF0.format(Math.round(v)); }
  function fmtW(w) { return w >= 10000 ? NF1.format(w / 1000) + ' кВт' : NF0.format(Math.round(w)) + ' Вт'; }
  function fmtKWh(wh) { return NF2.format(wh / 1000) + ' кВт·ч'; }
  function fmtEnergy(wh) { return Math.abs(wh) < 1000 ? NF0.format(Math.round(wh)) + ' Вт·ч' : fmtKWh(wh); }
  function splitDur(h) {
    const totalMin = Math.max(0, Math.floor(h * 60 + 1e-6));
    return { d: Math.floor(totalMin / 1440), h: Math.floor(totalMin / 60), m: totalMin % 60, totalMin };
  }
  function fmtDur(h) {
    if (!Number.isFinite(h)) return 'без ограничений';
    const p = splitDur(h);
    if (p.h >= 48) return `${p.d} д ${Math.floor((p.totalMin % 1440) / 60)} ч`;
    if (p.h === 0) return `${p.m} мин`;
    return `${p.h} ч ${String(p.m).padStart(2, '0')} мин`;
  }
  function fmtClock(date) { return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
  function fmtUntil(h, now) {
    now = now || new Date();
    if (!Number.isFinite(h)) return 'Расход отсутствует';
    if (h > 24 * 30) return 'Более 30 суток';
    const t = new Date(now.getTime() + h * 3600000);
    const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day1 = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
    const diff = Math.round((day1 - day0) / 86400000);
    const time = fmtClock(t);
    if (diff === 0) return `сегодня до ${time}`;
    if (diff === 1) return `завтра до ${time}`;
    if (diff === 2) return `послезавтра до ${time}`;
    return t.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' }) + ` до ${time}`;
  }

  const Calc = { simulate, cycleForecast, assess, schedule, deviceAvgW, normalizeState, defaultState, fmtDur, fmtUntil, splitDur, SYSTEM_FIELDS };

  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
  if (typeof document === 'undefined') return;

  /* ====================================================================
   * Состояние и хранение
   * ==================================================================== */

  let state = loadState();
  let saveTimer = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return normalizeState(JSON.parse(raw));
    } catch (e) { /* повреждённые данные — используем значения по умолчанию */ }
    return defaultState();
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* хранилище недоступно */ }
  }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 150); }

  /* ====================================================================
   * Утилиты DOM
   * ==================================================================== */

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (id, cls) => `<svg class="${cls || 'ic'}" aria-hidden="true"><use href="#${id}"/></svg>`;
  const devIcon = (name) => ic('i-' + name);
  const fmtInput = (v, dec) => {
    const r = Math.round(v * Math.pow(10, dec)) / Math.pow(10, dec);
    return String(r).replace('.', ',');
  };

  /* ====================================================================
   * Сценарии
   * ==================================================================== */

  function scenarioIds(s) { return s.all ? state.devices.map((d) => d.id) : s.on; }
  function enabledIds() { return state.devices.filter((d) => d.enabled).map((d) => d.id); }
  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const s = new Set(a);
    return b.every((x) => s.has(x));
  }
  function activeScenarioId() {
    const cur = enabledIds();
    const hit = state.scenarios.find((s) => sameSet(scenarioIds(s), cur));
    return hit ? hit.id : 'custom';
  }
  function activeScenarioName() {
    const id = activeScenarioId();
    if (id === 'custom') return 'Пользовательский';
    const s = state.scenarios.find((x) => x.id === id);
    return s ? s.name : '';
  }
  function applyIds(ids) {
    const set = new Set(ids);
    state.devices.forEach((d) => { d.enabled = set.has(d.id); });
  }
  function applyScenario(id) {
    if (id === 'custom') applyIds(state.customOn);
    else {
      const s = state.scenarios.find((x) => x.id === id);
      if (!s) return;
      applyIds(scenarioIds(s));
    }
    changed();
  }
  function devicesWith(ids) {
    const set = new Set(ids);
    return state.devices.map((d) => Object.assign({}, d, { enabled: set.has(d.id) }));
  }
  /** Ручное изменение набора приборов запоминается как «Пользовательский» сценарий. */
  function rememberCustom() {
    const id = activeScenarioId();
    if (id === 'custom') state.customOn = enabledIds();
  }

  function mainCycleDevice() {
    return state.devices.find((d) => d.mode === 'cycle' && d.icon === 'dishwasher') ||
      state.devices.find((d) => d.id === 'dishwasher' && d.mode === 'cycle') ||
      state.devices.find((d) => d.mode === 'cycle');
  }

  /* ====================================================================
   * Рендеринг: главный экран
   * ==================================================================== */

  let lastSim = null;
  let heroShownMin = null;
  let heroAnim = null;

  function heroHTML(totalMin, infinite) {
    if (infinite) return '<span class="v">∞</span>';
    const d = Math.floor(totalMin / 1440), h = Math.floor(totalMin / 60), m = totalMin % 60;
    if (h >= 48) return `<span class="v">${d}</span><span class="u">д</span><span class="v">${Math.floor((totalMin % 1440) / 60)}</span><span class="u">ч</span>`;
    if (h === 0) return `<span class="v">${m}</span><span class="u">мин</span>`;
    return `<span class="v">${h}</span><span class="u">ч</span><span class="v">${String(m).padStart(2, '0')}</span><span class="u">мин</span>`;
  }

  function animateHero(targetMin, infinite) {
    const el = $('#heroTime');
    cancelAnimationFrame(heroAnim);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (infinite || heroShownMin === null || reduce || heroShownMin === Infinity) {
      heroShownMin = infinite ? Infinity : targetMin;
      el.innerHTML = heroHTML(targetMin, infinite);
      return;
    }
    const from = heroShownMin, t0 = performance.now(), dur = 450;
    if (from === targetMin) { el.innerHTML = heroHTML(targetMin, false); return; }
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      const v = Math.round(from + (targetMin - from) * e);
      heroShownMin = v;
      el.innerHTML = heroHTML(v, false);
      if (k < 1) heroAnim = requestAnimationFrame(step);
    };
    heroAnim = requestAnimationFrame(step);
  }

  function renderHome() {
    const sys = state.system;
    const sim = simulate(sys, state.devices);
    lastSim = sim;
    const cyc = mainCycleDevice();
    const cycleInfo = cyc ? cycleForecast(sys, state.devices, cyc.id) : null;
    const alerts = assess(sys, sim, cycleInfo);

    // Hero
    const infinite = !Number.isFinite(sim.runtimeH);
    animateHero(infinite ? 0 : splitDur(sim.runtimeH).totalMin, infinite);
    renderUntil();
    const hero = $('#hero');
    const worst = alerts.some((a) => a.level === 'danger') ? 'danger' : alerts.some((a) => a.level === 'warn') ? 'warn' : '';
    hero.classList.toggle('is-danger', worst === 'danger');
    hero.classList.toggle('is-warn', worst === 'warn');
    const status = worst === 'danger' ? `<span class="pill danger">${ic('u-warn')}Перегрузка</span>`
      : worst === 'warn' ? `<span class="pill warn">${ic('u-warn')}Внимание</span>`
      : `<span class="pill ok">${ic('u-check')}Норма</span>`;
    $('#heroChips').innerHTML = `${status}<span class="pill">${esc(activeScenarioName())}</span><span class="pill">${sim.activeCount} ${plural(sim.activeCount, 'прибор', 'прибора', 'приборов')}</span>`;

    // Аккумулятор
    const soc = sys.socPct, res = Math.min(sys.reservePct, 100);
    const fill = $('#batFill');
    fill.style.width = `calc(${soc}% - ${soc / 100 * 8}px)`;
    fill.classList.toggle('crit', soc <= res);
    fill.classList.toggle('low', soc > res && soc - res < 15);
    $('#batReserve').style.width = res > 0 ? `calc(${res}% - ${res / 100 * 8}px)` : '0';
    $('#batReserve').style.display = res > 0 ? '' : 'none';
    $('#batPct').textContent = fmtInt(soc);
    const range = $('#socRange');
    if (document.activeElement !== range) range.value = soc;
    range.style.setProperty('--p', soc + '%');
    $('#socLegend').textContent = `резерв ${fmtInt(res)}% · ${NF1.format(sys.capacityKWh)} кВт·ч`;

    // Предупреждения
    $('#alerts').innerHTML = alerts.map((a) =>
      `<div class="alert ${a.level}">${ic(a.level === 'info' ? 'u-info' : 'u-warn')}<div><b>${esc(a.title)}</b><span>${esc(a.text)}</span></div></div>`
    ).join('');

    // Плитки
    const inv = sys.inverterW;
    const loadPct = sim.loadNowW / inv * 100;
    const peakPct = sim.peakMaxW / inv * 100;
    const tiles = [];
    tiles.push(tile('u-battery', 'Доступно', NF2.format(sim.usableWh / 1000), 'кВт·ч',
      `до резерва ${fmtInt(res)}%`, '', meter(sim.capWh ? sim.usableWh / sim.capWh * 100 : 0)));
    tiles.push(tile('u-bolt', 'Нагрузка', fmtInt(sim.loadNowW), 'Вт',
      `от АКБ ≈ ${fmtInt(sim.battNowW)} Вт`, sim.avgMaxW > inv ? 'danger' : ''));
    tiles.push(tile('u-peak', 'Пиковая', fmtInt(sim.peakMaxW), 'Вт',
      `номинал ${fmtW(inv)}`, sim.peakMaxW > inv ? 'warn' : ''));
    tiles.push(tile('u-gauge', 'Инвертор', fmtInt(loadPct), '%',
      `пик до ${fmtInt(peakPct)}%`, loadPct > 100 ? 'danger' : peakPct > 100 ? 'warn' : '',
      `<div class="meter"><i class="peak" style="width:${Math.min(100, peakPct)}%"></i><i style="width:${Math.min(100, loadPct)}%"></i></div>`));
    const fh = sim.firstHourWh;
    tiles.push(tile('u-hour', 'За 1 час', fh < 1000 ? fmtInt(fh) : NF2.format(fh / 1000), fh < 1000 ? 'Вт·ч' : 'кВт·ч',
      'с потерями инвертора'));
    if (cycleInfo) {
      const label = cyc.icon === 'dishwasher' ? 'После мойки' : 'После цикла';
      if (sim.usableWh <= 0) {
        tiles.push(tile('i-' + cyc.icon, label, '—', '', 'нет доступной энергии', 'danger'));
      } else if (cycleInfo.completes) {
        const endAt = fmtClock(new Date(Date.now() + cycleInfo.endH * 3600000));
        tiles.push(tile('i-' + cyc.icon, label, NF2.format(cycleInfo.remainingWh / 1000), 'кВт·ч',
          cycleInfo.hypothetical ? 'если запустить сейчас' : `окончание в ${endAt}`));
      } else {
        tiles.push(tile('i-' + cyc.icon, label, 'Не хватит', '',
          `нужно ещё ${fmtKWh(cycleInfo.deficitWh)}`, 'warn'));
      }
    } else {
      tiles.push(tile('u-clock', 'Исчерпание', infinite ? '—' : fmtClock(new Date(Date.now() + sim.runtimeH * 3600000)), '', 'расчётное время'));
    }
    $('#stats').innerHTML = tiles.join('');

    renderChart(sim);
    renderHomeScenarios();
    renderHomeDevices();
  }

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function meter(pct) { return `<div class="meter"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`; }

  function tile(icon, label, val, unit, sub, cls, extra) {
    const icHtml = icon.startsWith('i-') ? `<svg class="ic"><use href="#${icon}"/></svg>` : ic(icon);
    return `<div class="stat ${cls || ''}"><div class="stat-top">${icHtml}<span>${esc(label)}</span></div>` +
      `<div class="stat-val">${esc(val)}${unit ? `<small>${esc(unit)}</small>` : ''}</div>` +
      `<div class="stat-sub">${esc(sub || '')}</div>${extra || ''}</div>`;
  }

  function renderUntil() {
    const sim = lastSim;
    if (!sim) return;
    let text;
    if (sim.usableWh <= 0) text = 'Заряд на уровне резерва';
    else text = fmtUntil(sim.runtimeH);
    $('#heroUntil').innerHTML = `${ic('u-clock')}<span>${esc(text)}</span>`;
  }

  function niceStep(T) {
    const steps = [0.25, 0.5, 1, 2, 3, 4, 6, 12, 24, 48, 72, 168];
    for (const s of steps) if (T / s <= 4) return s;
    return 168;
  }

  function renderChart(sim) {
    const el = $('#chart');
    const sys = state.system;
    if (sim.capWh <= 0) { el.innerHTML = '<div class="empty">Нет данных</div>'; return; }
    const W = 340, H = 150, L = 34, R = 12, T = 10, B = 24;
    const lastEvent = Math.max(0, ...sim.segments.map((s) => (Number.isFinite(s.b) ? s.b : s.a)));
    const span = Number.isFinite(sim.runtimeH) && sim.runtimeH > 0 ? sim.runtimeH : Math.max(24, lastEvent);
    const res = sys.reservePct;
    const x = (t) => L + (Math.min(t, span) / span) * (W - L - R);
    const socAt = (wh) => res + (wh / sim.capWh) * 100;
    const y = (soc) => T + (1 - Math.max(0, Math.min(100, soc)) / 100) * (H - T - B);

    const pts = sim.curve.filter((p) => p[0] <= span + 1e-9).map((p) => [x(p[0]), y(socAt(p[1]))]);
    if (pts.length && pts[pts.length - 1][0] < x(span) - 0.5 && !Number.isFinite(sim.runtimeH)) {
      pts.push([x(span), pts[pts.length - 1][1]]);
    }
    const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const area = pts.length ? `${line} L${pts[pts.length - 1][0].toFixed(1)} ${y(0)} L${pts[0][0].toFixed(1)} ${y(0)} Z` : '';

    let grid = '';
    [100, 50, 0].forEach((v) => {
      grid += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis-t" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`;
    });
    if (res > 0) grid += `<line class="reserve" x1="${L}" x2="${W - R}" y1="${y(res)}" y2="${y(res)}"/>`;

    const step = niceStep(span);
    let ticks = `<text class="axis-t" x="${L}" y="${H - 6}" text-anchor="start">сейчас</text>`;
    for (let t = step; t < span - step * 0.35; t += step) {
      ticks += `<text class="axis-t" x="${x(t)}" y="${H - 6}" text-anchor="middle">+${t < 1 ? Math.round(t * 60) + 'м' : NF1.format(t) + 'ч'}</text>`;
    }
    ticks += `<text class="axis-t" x="${W - R}" y="${H - 6}" text-anchor="end">${Number.isFinite(sim.runtimeH) ? fmtClock(new Date(Date.now() + span * 3600000)) : '+' + NF0.format(span) + 'ч'}</text>`;

    let marks = '';
    sim.cycles.forEach((c) => {
      if (c.completes && c.endH < span) {
        const cx = x(c.endH), cy = y(socAt(c.remainingWh));
        const anchor = cx > W - 80 ? 'end' : 'start';
        marks += `<circle class="marker" cx="${cx}" cy="${cy}" r="4.5"/><text class="marker-t" x="${cx + (anchor === 'end' ? -8 : 8)}" y="${cy - 8}" text-anchor="${anchor}">${esc(c.name.split(' ')[0])} ✓</text>`;
      }
    });

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="График прогноза заряда">
      <defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stop-color="var(--accent)" stop-opacity="0.35"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>
      </linearGradient></defs>
      ${grid}<path d="${area}" fill="url(#chartFill)"/><path class="line" d="${line}"/>${marks}${ticks}</svg>`;
    $('#chartHint').textContent = Number.isFinite(sim.runtimeH) ? `до ${res}% за ${fmtDur(sim.runtimeH)}` : '';
  }

  function scenarioRuntime(ids) {
    return simulate(state.system, devicesWith(ids)).runtimeH;
  }

  function renderHomeScenarios() {
    const active = activeScenarioId();
    const items = state.scenarios.map((s) => ({ id: s.id, name: s.name, ids: scenarioIds(s) }));
    items.push({ id: 'custom', name: 'Пользовательский', ids: state.customOn });
    $('#homeScenarios').innerHTML = items.map((s) => {
      const rt = scenarioRuntime(s.ids);
      return `<button class="chip ${s.id === active ? 'is-active' : ''}" data-apply-scn="${esc(s.id)}" aria-pressed="${s.id === active}">
        <span class="chip-name">${esc(s.name)}</span><span class="chip-time">${esc(shortDur(rt))}</span></button>`;
    }).join('');
  }

  function shortDur(h) {
    if (!Number.isFinite(h)) return '∞';
    const p = splitDur(h);
    if (p.h >= 48) return `${p.d} д ${Math.floor((p.totalMin % 1440) / 60)} ч`;
    return p.h ? `${p.h} ч ${String(p.m).padStart(2, '0')} мин` : `${p.m} мин`;
  }

  function deviceSub(d) {
    if (d.mode === 'cycle') {
      const parts = [`${NF2.format(d.cycleWh / 1000)} кВт·ч`, `${fmtInt(d.durationMin)} мин`, `до ${fmtInt(d.peakW)} Вт`];
      if (d.startMin > 0) parts.push(`старт +${fmtInt(d.startMin)} мин`);
      return parts.join(' · ');
    }
    const parts = [`${fmtInt(d.avgW)} Вт`];
    if (d.peakW > d.avgW) parts.push(`пик ${fmtInt(d.peakW)} Вт`);
    if (d.durationMin > 0) parts.push(`${fmtDur(d.durationMin / 60)}`);
    if (d.mode === 'periodic') parts.push('цикл.');
    return parts.join(' · ');
  }

  function deviceRow(d, mode) {
    const sw = `<button class="switch" role="switch" aria-checked="${d.enabled}" aria-label="${esc(d.name)}" data-toggle-dev="${esc(d.id)}"></button>`;
    const attr = mode === 'home' ? `data-toggle-dev="${esc(d.id)}"` : `data-edit-dev="${esc(d.id)}"`;
    return `<div class="row row-tap ${d.enabled ? 'is-on' : 'is-off'}" ${attr}>
      <span class="row-icon">${devIcon(d.icon)}</span>
      <span class="row-main"><span class="row-title">${esc(d.name)}</span><span class="row-sub">${esc(deviceSub(d))}</span></span>
      ${sw}</div>`;
  }

  function renderHomeDevices() {
    const on = state.devices.filter((d) => d.enabled).length;
    $('#homeDevCount').textContent = `${on} из ${state.devices.length}`;
    $('#homeDevices').innerHTML = state.devices.length
      ? state.devices.map((d) => deviceRow(d, 'home')).join('')
      : '<div class="empty">Нет приборов. Добавьте их в разделе «Приборы».</div>';
  }

  /* ====================================================================
   * Рендеринг: приборы, сценарии, система
   * ==================================================================== */

  function renderDevices() {
    $('#deviceList').innerHTML = state.devices.length
      ? state.devices.map((d) => deviceRow(d, 'edit')).join('')
      : '<div class="empty">Список пуст</div>';
  }

  function renderScenarios() {
    const active = activeScenarioId();
    const rows = state.scenarios.map((s) => scenarioRow(s.id, s.name, scenarioIds(s), active, s.builtIn, s.all));
    rows.push(scenarioRow('custom', 'Пользовательский', state.customOn, active, true, false));
    $('#scenarioList').innerHTML = rows.join('');
  }

  function scenarioRow(id, name, ids, active, builtIn, all) {
    const n = ids.length;
    const rt = scenarioRuntime(ids);
    const isActive = id === active;
    return `<div class="row row-tap ${isActive ? 'is-on' : ''}" data-apply-scn="${esc(id)}">
      <span class="row-icon">${ic(isActive ? 'u-check' : 'u-layers')}</span>
      <span class="row-main"><span class="row-title">${esc(name)}</span>
      <span class="row-sub">${n} ${plural(n, 'прибор', 'прибора', 'приборов')} · ${esc(shortDur(rt))}</span></span>
      ${all ? '' : `<button class="icon-btn" data-edit-scn="${esc(id)}" aria-label="Изменить сценарий">${ic('u-edit')}</button>`}
    </div>`;
  }

  function renderSettings() {
    const sys = state.system;
    $('#systemForm').innerHTML = SYSTEM_FIELDS.map((f) => `
      <label class="field" data-field="${f.key}">
        <span class="field-label"><b>${esc(f.label)}</b><small>${esc(f.hint)}</small></span>
        <span class="input-wrap"><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
          data-sys="${f.key}" value="${fmtInput(sys[f.key], f.dec)}" aria-label="${esc(f.label)}"><span class="unit">${esc(f.unit)}</span></span>
      </label>`).join('');
    $$('#themeSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeVal === state.theme)));
    $('#versionLabel').textContent = `Версия ${APP_VERSION}`;
  }

  function syncSettingsInput(key) {
    const inp = $(`[data-sys="${key}"]`);
    const f = SYSTEM_FIELDS.find((x) => x.key === key);
    if (inp && document.activeElement !== inp) inp.value = fmtInput(state.system[key], f.dec);
  }

  /* ====================================================================
   * Навигация и общий цикл обновления
   * ==================================================================== */

  let currentView = state.ui.tab;

  function changed() {
    save();
    renderHome();
    if (currentView === 'devices') renderDevices();
    if (currentView === 'scenarios') renderScenarios();
  }

  function showView(name, scroll) {
    currentView = name;
    state.ui.tab = name;
    save();
    $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
    $$('.tab').forEach((t) => {
      const on = t.dataset.view === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-current', on ? 'page' : 'false');
    });
    $('#topTitle').textContent = $('#view-' + name).dataset.title;
    if (name === 'devices') renderDevices();
    if (name === 'scenarios') renderScenarios();
    if (name === 'settings') renderSettings();
    if (scroll !== false) window.scrollTo({ top: 0 });
  }

  /* ====================================================================
   * Нижний лист (sheet)
   * ==================================================================== */

  let sheetClose = null;

  function openSheet(html, onClose) {
    const sheet = $('#sheet');
    $('#sheetContent').innerHTML = html;
    $('#sheetContent').scrollTop = 0;
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
    $('#backdrop').classList.add('is-open');
    sheetClose = onClose || null;
  }
  function closeSheet() {
    const sheet = $('#sheet');
    if (!sheet.classList.contains('is-open')) return;
    if (document.activeElement && sheet.contains(document.activeElement)) document.activeElement.blur();
    sheet.classList.remove('is-open');
    sheet.style.transform = '';
    sheet.setAttribute('aria-hidden', 'true');
    $('#backdrop').classList.remove('is-open');
    const cb = sheetClose;
    sheetClose = null;
    if (cb) cb();
  }
  function sheetHead(title) {
    return `<div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close-sheet aria-label="Закрыть">${ic('u-close')}</button></div>`;
  }

  // Закрытие свайпом вниз
  (function swipeToClose() {
    const sheet = $('#sheet');
    let startY = null, dy = 0;
    sheet.addEventListener('touchstart', (e) => {
      const content = $('#sheetContent');
      const fromGrip = e.target.closest('.sheet-grip, .sheet-head');
      if (content.scrollTop > 0 && !fromGrip) { startY = null; return; }
      if (e.target.closest('input, .range')) { startY = null; return; }
      startY = e.touches[0].clientY; dy = 0;
    }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      dy = e.touches[0].clientY - startY;
      if (dy > 0) { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; }
    }, { passive: true });
    sheet.addEventListener('touchend', () => {
      if (startY === null) return;
      sheet.style.transition = '';
      if (dy > 110) closeSheet(); else sheet.style.transform = '';
      startY = null;
    });
  })();

  /* ====================================================================
   * Редактор прибора
   * ==================================================================== */

  let editDev = null;      // редактируемый объект (живой из state или черновик)
  let editIsNew = false;

  function openDeviceEditor(id, template) {
    if (id) {
      editDev = state.devices.find((d) => d.id === id);
      editIsNew = false;
      if (!editDev) return;
    } else {
      editDev = normalizeDevice(Object.assign({ name: 'Новый прибор', icon: 'plug', mode: 'constant', avgW: 100, peakW: 150, enabled: true }, template || {}));
      editDev.id = uid();
      editIsNew = true;
    }
    openSheet(deviceEditorHTML(), () => { editDev = null; });
  }

  function devField(key, label, hint, unit, dec, val) {
    return `<label class="field" data-field="${key}"><span class="field-label"><b>${esc(label)}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</span>
      <span class="input-wrap"><input type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" data-dev="${key}" data-dec="${dec}" value="${fmtInput(val, dec)}" aria-label="${esc(label)}"><span class="unit">${esc(unit)}</span></span></label>`;
  }

  function deviceEditorHTML() {
    const d = editDev;
    const modeSeg = Object.keys(MODES).map((m) => `<button role="radio" data-mode="${m}" aria-checked="${d.mode === m}">${MODES[m].label}</button>`).join('');
    let fields;
    if (d.mode === 'cycle') {
      fields = devField('cycleKWh', 'Энергия за цикл', 'Из паспорта программы', 'кВт·ч', 2, d.cycleWh / 1000) +
        devField('durationMin', 'Длительность цикла', '', 'мин', 0, d.durationMin) +
        devField('peakW', 'Пиковая мощность', 'Нагрев воды, пуск', 'Вт', 0, d.peakW) +
        devField('startMin', 'Запуск через', '0 — сейчас', 'мин', 0, d.startMin);
    } else {
      fields = devField('avgW', 'Средняя мощность', d.mode === 'periodic' ? 'С учётом пауз' : 'В среднем за час', 'Вт', 0, d.avgW) +
        devField('peakW', 'Пиковая мощность', 'Пусковая / максимальная', 'Вт', 0, d.peakW) +
        devField('durationMin', 'Продолжительность', '0 — без ограничения', 'мин', 0, d.durationMin);
    }
    const tpl = editIsNew ? `<div class="label">Шаблоны</div><div class="templates">${TEMPLATES.map((t, i) =>
      `<button data-template="${i}">${devIcon(t.icon)}${esc(t.name)}</button>`).join('')}</div>` : '';
    return sheetHead(editIsNew ? 'Новый прибор' : 'Прибор') + tpl +
      `<div class="label">Название</div>
      <input class="text-input" data-dev-text="name" maxlength="40" value="${esc(d.name)}" placeholder="Название" aria-label="Название">
      <input class="text-input" style="margin-top:8px" data-dev-text="note" maxlength="60" value="${esc(d.note)}" placeholder="Примечание (программа, модель)" aria-label="Примечание">
      <div class="label">Иконка</div>
      <div class="icon-grid" role="radiogroup" aria-label="Иконка">${DEVICE_ICONS.map((n) =>
        `<button role="radio" data-icon="${n}" aria-checked="${d.icon === n}" aria-label="${n}">${devIcon(n)}</button>`).join('')}</div>
      <div class="label">Тип потребления</div>
      <div class="segmented" role="radiogroup" style="margin-top:0">${modeSeg}</div>
      <p class="calc-note">${esc(MODES[d.mode].hint)}</p>
      <div class="card form" style="margin-top:12px" id="devFields">${fields}</div>
      <p class="calc-note" id="devCalcNote">${deviceCalcNote(d)}</p>
      <div class="card list" style="margin-top:12px">
        <div class="row"><span class="row-main"><span class="row-title">Включён</span></span>
        <button class="switch" role="switch" aria-checked="${d.enabled}" data-dev-enabled aria-label="Включён"></button></div>
      </div>
      <div class="btn-row">
        ${editIsNew ? '<button class="btn" data-close-sheet>Отмена</button><button class="btn btn-primary" data-dev-add>Добавить</button>'
          : `<button class="btn btn-danger" data-dev-delete>${ic('u-trash')}Удалить</button><button class="btn btn-primary" data-close-sheet>Готово</button>`}
      </div>`;
  }

  function deviceCalcNote(d) {
    const s = schedule(d);
    const eff = state.system.efficiencyPct / 100;
    if (d.mode === 'cycle') {
      return `Средняя мощность цикла: <b>${fmtInt(s.avgW)} Вт</b>. С АКБ за цикл: ≈ ${fmtEnergy(d.cycleWh / eff)} (без учёта холостого хода).`;
    }
    const perHour = s.avgW / eff;
    return `С учётом КПД инвертора с АКБ: ≈ <b>${fmtInt(perHour)} Вт·ч</b> в час.` +
      (d.durationMin > 0 ? ` За ${fmtDur(d.durationMin / 60)}: ≈ ${fmtEnergy(perHour * d.durationMin / 60)}.` : '');
  }

  function onDeviceInput(inp) {
    const key = inp.dataset.dev;
    const d = editDev;
    const raw = inp.value.trim().replace(',', '.');
    const v = parseFloat(raw);
    const lim = key === 'cycleKWh' ? [0, LIMITS.cycleWh[1] / 1000] : LIMITS[key];
    const ok = raw !== '' && /^\d*\.?\d*$/.test(raw) && Number.isFinite(v) && v >= lim[0] && v <= lim[1] && !(key === 'durationMin' && d.mode === 'cycle' && v < 1);
    inp.closest('.field').classList.toggle('invalid', !ok);
    if (!ok) return;
    if (key === 'cycleKWh') d.cycleWh = v * 1000; else d[key] = v;
    if (d.mode === 'cycle') d.avgW = Math.round(schedule(d).avgW);
    $('#devCalcNote').innerHTML = deviceCalcNote(d);
    if (!editIsNew) changed();
  }

  function onDeviceBlur(inp) {
    const key = inp.dataset.dev;
    const d = editDev;
    if (!d) return;
    const dec = +inp.dataset.dec;
    const val = key === 'cycleKWh' ? d.cycleWh / 1000 : d[key];
    inp.value = fmtInput(val, dec);
    inp.closest('.field').classList.remove('invalid');
  }

  /* ====================================================================
   * Редактор сценария
   * ==================================================================== */

  let editScn = null; // { id|null, name, on:Set, builtIn, custom }

  function openScenarioEditor(id) {
    if (id === 'custom') {
      editScn = { id: 'custom', name: 'Пользовательский', on: new Set(state.customOn), builtIn: true, custom: true };
    } else if (id) {
      const s = state.scenarios.find((x) => x.id === id);
      if (!s || s.all) return;
      editScn = { id: s.id, name: s.name, on: new Set(s.on), builtIn: s.builtIn };
    } else {
      const n = state.scenarios.filter((s) => !s.builtIn).length + 1;
      editScn = { id: null, name: `Мой сценарий ${n}`, on: new Set(enabledIds()), builtIn: false };
    }
    openSheet(scenarioEditorHTML(), () => { editScn = null; });
  }

  function scenarioEditorHTML() {
    const s = editScn;
    const rows = state.devices.map((d) => `<button class="check-row" role="checkbox" aria-checked="${s.on.has(d.id)}" data-scn-dev="${esc(d.id)}">
      <span class="row-icon">${devIcon(d.icon)}</span><span class="row-main"><span class="row-title">${esc(d.name)}</span>
      <span class="row-sub">${esc(deviceSub(d))}</span></span><span class="checkmark">${ic('u-check')}</span></button>`).join('');
    const canDelete = s.id && !s.builtIn;
    return sheetHead(s.id ? 'Сценарий' : 'Новый сценарий') +
      (s.custom ? '' : `<div class="label">Название</div><input class="text-input" data-scn-name maxlength="40" value="${esc(s.name)}" aria-label="Название сценария">`) +
      `<div class="label">Приборы · <span id="scnRuntime">${esc(shortDur(scenarioRuntime([...s.on])))}</span></div>
      <div class="card list">${rows || '<div class="empty">Нет приборов</div>'}</div>
      <button class="btn btn-block" data-scn-fill>${ic('u-refresh')}Взять текущий набор</button>
      <div class="btn-row">
        ${canDelete ? `<button class="btn btn-danger" data-scn-delete>${ic('u-trash')}Удалить</button>` : '<button class="btn" data-close-sheet>Отмена</button>'}
        <button class="btn btn-primary" data-scn-save>${ic('u-save')}Сохранить</button>
      </div>`;
  }

  function saveScenario(applyAfter) {
    const s = editScn;
    const on = state.devices.filter((d) => s.on.has(d.id)).map((d) => d.id);
    let applyId;
    if (s.custom) {
      state.customOn = on;
      applyId = 'custom';
    } else if (s.id) {
      const sc = state.scenarios.find((x) => x.id === s.id);
      sc.name = str(s.name, 40, sc.name);
      sc.on = on;
      applyId = sc.id;
    } else {
      const sc = { id: 's' + uid(), name: str(s.name, 40, 'Мой сценарий'), builtIn: false, all: false, on };
      state.scenarios.push(sc);
      applyId = sc.id;
    }
    closeSheet();
    if (applyAfter) applyScenario(applyId); else changed();
    toast('Сценарий сохранён');
  }

  /* ====================================================================
   * Справка
   * ==================================================================== */

  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    return window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  let deferredPrompt = null;

  function openInstallHelp() {
    const installed = isStandalone();
    openSheet(sheetHead('Установка на iPhone') +
      (installed ? `<div class="alert info">${ic('u-check')}<div><b>Приложение уже установлено</b><span>Оно работает без интернета.</span></div></div>` : '') +
      `<div class="card"><ol class="steps">
        <li>Откройте эту страницу в <b>Safari</b>.</li>
        <li>Нажмите кнопку «Поделиться» ${ic('u-share')} внизу экрана (на iPad — вверху).</li>
        <li>Прокрутите список и выберите «На экран „Домой“» ${ic('u-addbox')}.</li>
        <li>Нажмите «Добавить». Иконка «Автономность» появится на экране «Домой».</li>
        <li>Запускайте приложение с иконки — оно откроется на весь экран и будет работать без интернета, в том числе в авиарежиме.</li>
      </ol></div>
      ${deferredPrompt ? `<button class="btn btn-primary btn-block" data-install-now>${ic('u-download')}Установить сейчас</button>` : ''}
      <p class="calc-note">Android (Chrome): меню ⋮ → «Установить приложение». macOS/Windows (Chrome, Edge): значок установки в адресной строке. Safari на Mac: «Файл» → «Добавить в Dock».</p>`);
  }

  function openModelHelp() {
    const s = state.system;
    openSheet(sheetHead('Как считается прогноз') + `<div class="card prose">
      <p><b>1. Доступная энергия</b> — только часть заряда выше резерва:</p>
      <div class="formula">E = C × max(0, SOC − Резерв) / 100</div>
      <p><b>2. Мощность со стороны аккумулятора</b> — потери КПД применяются один раз к суммарной нагрузке, холостой ход инвертора — один раз:</p>
      <div class="formula">P_акб = P_нагрузки / КПД + P_хх</div>
      <p><b>3. Расчёт по интервалам.</b> Время делится на отрезки по моментам включения и окончания приборов (цикл посудомойки, приборы с ограниченной длительностью). Энергия списывается отрезок за отрезком; если её не хватает внутри отрезка, момент исчерпания находится внутри него. Поэтому корректно учитывается и окончание мойки, и ситуация, когда заряда не хватает на полный цикл.</p>
      <p><b>4. Средняя и пиковая нагрузка считаются отдельно.</b> Энергия — только по средней мощности (для посудомойки: 1,1 кВт·ч ÷ 2,5 ч = 440 Вт, а не 2200 Вт). Пиковая — сумма пиковых мощностей приборов, работающих одновременно (худший случай), используется только для проверки перегрузки инвертора.</p>
      <p><b>5. Холостой ход</b> (${fmtInt(s.idleW)} Вт) расходуется, даже когда все приборы выключены, поэтому время автономности всегда конечно.</p>
      <p><b>Допущения.</b> КПД считается постоянным; на малой нагрузке реальный КПД инвертора ниже. Не учитываются старение и температура аккумулятора, разброс SOC по данным BMS и реальное включение компрессоров. Результат — прогноз, а не измерение.</p>
    </div>`);
  }

  /* ====================================================================
   * Тост
   * ==================================================================== */

  let toastTimer = null;
  function toast(msg, actionLabel, action, ms) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button>${esc(actionLabel)}</button>` : ''}`;
    if (actionLabel) el.querySelector('button').onclick = () => { el.classList.remove('is-open'); action(); };
    el.classList.add('is-open');
    clearTimeout(toastTimer);
    if (ms !== 0) toastTimer = setTimeout(() => el.classList.remove('is-open'), ms || 2200);
  }

  /* ====================================================================
   * Баннер установки
   * ==================================================================== */

  function renderInstallBanner() {
    const el = $('#installBanner');
    if (isStandalone() || state.ui.installDismissed) { el.innerHTML = ''; return; }
    if (isIOS()) {
      el.innerHTML = `<div class="install"><img src="icons/apple-touch-icon.png" alt="">
        <div class="install-text"><b>Установите на iPhone</b>Нажмите ${ic('u-share')} и выберите «На экран „Домой“»</div>
        <button class="icon-btn" data-dismiss-install aria-label="Скрыть">${ic('u-close')}</button></div>`;
    } else if (deferredPrompt) {
      el.innerHTML = `<div class="install"><img src="icons/icon-192.png" alt="">
        <div class="install-text"><b>Установить приложение</b>Работает без интернета</div>
        <button class="btn btn-primary" style="min-height:38px;padding:0 14px" data-install-now>Установить</button>
        <button class="icon-btn" data-dismiss-install aria-label="Скрыть">${ic('u-close')}</button></div>`;
    } else {
      el.innerHTML = '';
    }
  }

  /* ====================================================================
   * Тема
   * ==================================================================== */

  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', state.theme);
    const dark = state.theme === 'dark' || (state.theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    $$('meta[name="theme-color"]').forEach((m) => {
      if (state.theme === 'auto') m.setAttribute('content', m.media.includes('dark') ? '#000000' : '#f2f2f7');
      else m.setAttribute('content', dark ? '#000000' : '#f2f2f7');
    });
  }

  /* ====================================================================
   * Экспорт / импорт / сброс
   * ==================================================================== */

  async function exportSettings() {
    saveNow();
    const data = { app: 'avtonomnost', format: 1, version: APP_VERSION, exportedAt: new Date().toISOString(), settings: state };
    const json = JSON.stringify(data, null, 2);
    const d = new Date();
    const name = `avtonomnost-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    const blob = new Blob([json], { type: 'application/json' });
    try {
      if (isIOS() && typeof File !== 'undefined' && navigator.canShare) {
        const file = new File([blob], name, { type: 'application/json' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'Настройки «Автономность»' });
          return;
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Файл настроек сохранён');
  }

  function importSettings(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const payload = data && data.app === 'avtonomnost' ? data.settings : data;
        if (!payload || typeof payload !== 'object' || !payload.system || !Array.isArray(payload.devices)) throw new Error('format');
        if (!window.confirm('Заменить текущие настройки данными из файла?')) return;
        state = normalizeState(payload);
        saveNow();
        afterGlobalChange();
        toast('Настройки импортированы');
      } catch (e) {
        toast('Не удалось прочитать файл настроек', null, null, 3000);
      }
    };
    reader.onerror = () => toast('Ошибка чтения файла');
    reader.readAsText(file);
  }

  function resetSettings() {
    if (!window.confirm('Сбросить все параметры, приборы и сценарии до заводских значений?')) return;
    const dismissed = state.ui.installDismissed;
    state = defaultState();
    state.ui.installDismissed = dismissed;
    state.ui.tab = currentView;
    saveNow();
    afterGlobalChange();
    toast('Настройки сброшены');
  }

  function afterGlobalChange() {
    applyTheme();
    heroShownMin = null;
    renderHome();
    renderSettings();
    renderDevices();
    renderScenarios();
    renderInstallBanner();
  }

  /* ====================================================================
   * События
   * ==================================================================== */

  function toggleDevice(id) {
    const d = state.devices.find((x) => x.id === id);
    if (!d) return;
    d.enabled = !d.enabled;
    if (editDev && editDev.id === id) {
      const sw = $('[data-dev-enabled]');
      if (sw) sw.setAttribute('aria-checked', String(d.enabled));
    }
    rememberCustom();
    changed();
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    let el;

    if ((el = t.closest('[data-close-sheet]'))) { closeSheet(); return; }
    if (t.closest('#backdrop')) { closeSheet(); return; }
    if ((el = t.closest('.tab'))) { showView(el.dataset.view); return; }

    // Приборы
    if ((el = t.closest('[data-toggle-dev]'))) { toggleDevice(el.dataset.toggleDev); return; }
    if ((el = t.closest('[data-edit-dev]'))) { openDeviceEditor(el.dataset.editDev); return; }
    if ((el = t.closest('#addDeviceBtn'))) { openDeviceEditor(null); return; }

    // Редактор прибора
    if (editDev) {
      if ((el = t.closest('[data-icon]'))) {
        editDev.icon = el.dataset.icon;
        $$('[data-icon]').forEach((b) => b.setAttribute('aria-checked', String(b === el)));
        if (!editIsNew) changed();
        return;
      }
      if ((el = t.closest('[data-mode]'))) {
        const m = el.dataset.mode;
        if (m === editDev.mode) return;
        editDev.mode = m;
        if (m === 'cycle') {
          if (!editDev.cycleWh) editDev.cycleWh = Math.round(editDev.avgW * Math.max(1, editDev.durationMin || 60) / 60);
          if (editDev.durationMin < 1) editDev.durationMin = 60;
          editDev.avgW = Math.round(schedule(editDev).avgW);
        }
        const scroll = $('#sheetContent').scrollTop;
        $('#sheetContent').innerHTML = deviceEditorHTML();
        $('#sheetContent').scrollTop = scroll;
        if (!editIsNew) changed();
        return;
      }
      if ((el = t.closest('[data-template]'))) {
        const tpl = TEMPLATES[+el.dataset.template];
        const keepId = editDev.id;
        editDev = normalizeDevice(Object.assign({ enabled: true, note: '' }, tpl));
        editDev.id = keepId;
        $('#sheetContent').innerHTML = deviceEditorHTML();
        return;
      }
      if (t.closest('[data-dev-enabled]')) {
        if (editIsNew) {
          editDev.enabled = !editDev.enabled;
          $('[data-dev-enabled]').setAttribute('aria-checked', String(editDev.enabled));
        } else toggleDevice(editDev.id);
        return;
      }
      if (t.closest('[data-dev-add]')) {
        const nameInp = $('[data-dev-text="name"]');
        editDev.name = str(nameInp ? nameInp.value : editDev.name, 40, 'Прибор');
        state.devices.push(editDev);
        if (editDev.enabled) rememberCustom();
        const name = editDev.name;
        closeSheet();
        changed();
        renderDevices();
        toast(`«${name}» добавлен`);
        return;
      }
      if (t.closest('[data-dev-delete]')) {
        const d = editDev;
        if (!window.confirm(`Удалить «${d.name}»?`)) return;
        state.devices = state.devices.filter((x) => x.id !== d.id);
        state.scenarios.forEach((s) => { s.on = s.on.filter((id) => id !== d.id); });
        state.customOn = state.customOn.filter((id) => id !== d.id);
        closeSheet();
        changed();
        renderDevices();
        toast('Прибор удалён');
        return;
      }
    }

    // Сценарии
    if ((el = t.closest('[data-edit-scn]'))) { openScenarioEditor(el.dataset.editScn); return; }
    if ((el = t.closest('[data-apply-scn]'))) {
      applyScenario(el.dataset.applyScn);
      if (navigator.vibrate) navigator.vibrate(8);
      return;
    }
    if (t.closest('#addScenarioBtn')) { openScenarioEditor(null); return; }
    if (editScn) {
      if ((el = t.closest('[data-scn-dev]'))) {
        const id = el.dataset.scnDev;
        if (editScn.on.has(id)) editScn.on.delete(id); else editScn.on.add(id);
        el.setAttribute('aria-checked', String(editScn.on.has(id)));
        $('#scnRuntime').textContent = shortDur(scenarioRuntime([...editScn.on]));
        return;
      }
      if (t.closest('[data-scn-fill]')) {
        editScn.on = new Set(enabledIds());
        $$('[data-scn-dev]').forEach((b) => b.setAttribute('aria-checked', String(editScn.on.has(b.dataset.scnDev))));
        $('#scnRuntime').textContent = shortDur(scenarioRuntime([...editScn.on]));
        return;
      }
      if (t.closest('[data-scn-save]')) { saveScenario(true); return; }
      if (t.closest('[data-scn-delete]')) {
        if (!window.confirm(`Удалить сценарий «${editScn.name}»?`)) return;
        const id = editScn.id;
        state.scenarios = state.scenarios.filter((s) => s.id !== id);
        closeSheet();
        changed();
        renderScenarios();
        toast('Сценарий удалён');
        return;
      }
    }

    // Система
    if ((el = t.closest('[data-theme-val]'))) {
      state.theme = el.dataset.themeVal;
      save(); applyTheme(); renderSettings();
      return;
    }
    if (t.closest('#exportBtn')) { exportSettings(); return; }
    if (t.closest('#resetBtn')) { resetSettings(); return; }
    if (t.closest('#installHelpBtn')) { openInstallHelp(); return; }
    if (t.closest('#modelHelpBtn')) { openModelHelp(); return; }
    if (t.closest('#updateBtn')) { checkForUpdate(true); return; }

    // Установка
    if (t.closest('[data-dismiss-install]')) { state.ui.installDismissed = true; save(); renderInstallBanner(); return; }
    if (t.closest('[data-install-now]')) {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.finally(() => { deferredPrompt = null; renderInstallBanner(); closeSheet(); });
      } else if (isIOS()) openInstallHelp();
      return;
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'socRange') {
      state.system.socPct = num(t.value, 0, 100, state.system.socPct);
      syncSettingsInput('socPct');
      save();
      renderHome();
      return;
    }
    if (t.dataset.sys) {
      const f = SYSTEM_FIELDS.find((x) => x.key === t.dataset.sys);
      const raw = t.value.trim().replace(',', '.');
      const v = parseFloat(raw);
      const ok = raw !== '' && /^\d*\.?\d*$/.test(raw) && Number.isFinite(v) && v >= f.min && v <= f.max;
      t.closest('.field').classList.toggle('invalid', !ok);
      if (!ok) return;
      state.system[f.key] = v;
      save();
      renderHome();
      return;
    }
    if (t.dataset.dev && editDev) { onDeviceInput(t); return; }
    if (t.dataset.devText && editDev) {
      const key = t.dataset.devText;
      editDev[key] = key === 'name' ? (t.value.slice(0, 40)) : t.value.slice(0, 60);
      if (!editIsNew) { save(); if (key === 'name') { renderHomeDevices(); if (currentView === 'devices') renderDevices(); } }
      return;
    }
    if (t.hasAttribute('data-scn-name') && editScn) { editScn.name = t.value; return; }
  });

  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.sys) {
      const f = SYSTEM_FIELDS.find((x) => x.key === t.dataset.sys);
      t.value = fmtInput(state.system[f.key], f.dec);
      t.closest('.field').classList.remove('invalid');
    } else if (t.dataset && t.dataset.dev) {
      onDeviceBlur(t);
    } else if (t.dataset && t.dataset.devText === 'name' && editDev) {
      editDev.name = str(t.value, 40, 'Прибор');
      t.value = editDev.name;
      if (!editIsNew) { save(); renderHomeDevices(); if (currentView === 'devices') renderDevices(); }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheet();
    if (e.key === 'Enter' && e.target.matches && e.target.matches('input[type="text"], input:not([type])')) e.target.blur();
  });

  $('#importInput').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importSettings(f);
    e.target.value = '';
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    renderInstallBanner();
  });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; renderInstallBanner(); });

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => applyTheme();
    if (mq.addEventListener) mq.addEventListener('change', onScheme); else if (mq.addListener) mq.addListener(onScheme);
  }

  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow();
    else { renderUntil(); checkForUpdate(false); }
  });
  setInterval(() => { if (document.visibilityState === 'visible') { renderUntil(); } }, 30000);

  /* ====================================================================
   * Service Worker и обновления
   * ==================================================================== */

  let swReg = null;
  let waitingWorker = null;
  let updateRequested = false; // перезагрузка только по кнопке «Обновить», а не при первой установке SW

  function promptUpdate(worker) {
    waitingWorker = worker;
    toast('Доступна новая версия', 'Обновить', () => { updateRequested = true; worker.postMessage({ type: 'SKIP_WAITING' }); }, 0);
  }

  function checkForUpdate(manual) {
    if (!swReg) { if (manual) toast(location.protocol === 'https:' || location.hostname === 'localhost' ? 'Офлайн-режим ещё не готов' : 'Нужен HTTPS для офлайн-режима'); return; }
    if (waitingWorker) { promptUpdate(waitingWorker); return; }
    swReg.update().then(() => {
      if (swReg.waiting) promptUpdate(swReg.waiting);
      else if (manual) setTimeout(() => { if (!waitingWorker && !swReg.installing) toast(`Установлена последняя версия ${APP_VERSION}`); }, 600);
    }).catch(() => { if (manual) toast('Нет связи с сервером'); });
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing || !updateRequested) return;
      refreshing = true;
      saveNow();
      location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
        swReg = reg;
        if (reg.waiting && navigator.serviceWorker.controller) promptUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(nw);
          });
        });
      }).catch(() => { /* без SW приложение работает онлайн */ });
    });
  }

  /* ====================================================================
   * Старт
   * ==================================================================== */

  applyTheme();
  renderInstallBanner();
  renderHome();
  showView(currentView, false);
  // Сохраняем нормализованное состояние сразу (первый запуск или миграция)
  saveNow();
})();
