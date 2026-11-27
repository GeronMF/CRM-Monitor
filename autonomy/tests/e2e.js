// E2E-перевірка в Chromium (Playwright): піддиректорія, офлайн, збереження, адаптивність.
// Запуск: node tests/e2e.js [каталог_для_скриншотів]
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.join(__dirname, '..', 'app');
const SUBDIR = '/autonomy/';
const SHOTS = process.argv[2] || path.join(__dirname, 'shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.md': 'text/markdown' };

let swOverride = null; // імітація викладки нової версії на хостинг
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url.split('?')[0]);
      if (!u.startsWith(SUBDIR)) { res.writeHead(404); return res.end('not found'); }
      let f = path.join(ROOT, u.slice(SUBDIR.length));
      if (f.endsWith(path.sep) || u === SUBDIR) f = path.join(f, 'index.html');
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
      if (swOverride && f.endsWith('sw.js')) {
        res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(f, 'utf8').replace(/VERSION = '[^']+'/, `VERSION = '${swOverride}'`));
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

let failures = 0;
function check(cond, msg) { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) failures++; }

async function noHScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 0.5 && document.body.scrollWidth <= window.innerWidth + 0.5);
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}${SUBDIR}`;
  const browser = await chromium.launch();
  const errors = [];

  // ---------- iPhone 13, тёмная тема ----------
  const ctx = await browser.newContext({ ...devices['iPhone 13'], colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  console.log('Загрузка в поддиректории ' + SUBDIR);
  await page.goto(base);
  await page.waitForSelector('#heroTime .v');
  const hero = (await page.textContent('#heroTime')).replace(/\s+/g, '');
  check(hero === '6ч06мин', 'по умолчанию 6 ч 06 мин (получено: ' + hero + ')');
  check(await page.locator('.stat').count() === 6, '6 плиток показателей');
  check(await page.locator('#homeScenarios .chip').count() === 7, '7 сценариев (6 + пользовательский)');
  check(await page.locator('#homeDevices .row').count() === 10, '10 приборов');
  check((await page.textContent('#heroChips')).includes('Все приборы'), 'активен сценарий «Все приборы»');
  await page.screenshot({ path: path.join(SHOTS, '01-home-dark.png'), fullPage: true });

  // Service Worker
  const swOk = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active && r.scope; });
  check(typeof swOk === 'string' && swOk.endsWith(SUBDIR), 'Service Worker активен, scope = ' + swOk);
  const cached = await page.evaluate(async () => { const keys = await caches.keys(); const c = await caches.open(keys[0]); return { keys, n: (await c.keys()).length }; });
  check(cached.keys.length === 1 && cached.keys[0] === 'avtonomnost-1.0.0' && cached.n === 8, `кеш ${cached.keys} содержит ${cached.n} файлов`);

  // Ночной режим
  await page.click('[data-apply-scn="night"]');
  const nightHero = (await page.textContent('#heroTime')).replace(/\s+/g, '');
  await page.waitForTimeout(600);
  const nightHero2 = (await page.textContent('#heroTime')).replace(/\s+/g, '');
  const expectedNight = 4500 / ((60 + 15 + 8 + 20) / 0.91 + 30); // ≈ 31,4 ч
  const em = Math.floor(expectedNight * 60);
  check(nightHero2 === `${Math.floor(em / 60)}ч${String(em % 60).padStart(2, '0')}мин`, `ночной режим: ${nightHero2} (ожидалось ${Math.floor(em / 60)} ч ${em % 60} мин)`);
  check(await page.locator('[data-apply-scn="night"].is-active').count() === 1, 'чип «Ночной режим» активен');

  // Ручное переключение → пользовательский
  await page.click('#homeDevices [data-toggle-dev="tv"]');
  check(await page.locator('[data-apply-scn="custom"].is-active').count() === 1, 'ручное изменение → «Пользовательский»');

  // SOC-слайдер
  await page.$eval('#socRange', (el) => { el.value = 40; el.dispatchEvent(new Event('input', { bubbles: true })); });
  check((await page.textContent('#batPct')) === '40', 'слайдер заряда → 40%');

  // Перегрузка: инвертор 2000 Вт
  await page.click('.tab[data-view="settings"]');
  const inv = page.locator('[data-sys="inverterW"]');
  await inv.fill('2000');
  await page.click('.tab[data-view="home"]');
  await page.click('[data-apply-scn="all"]');
  check((await page.textContent('#alerts')).includes('Возможна перегрузка'), 'предупреждение о пиковой перегрузке при 2000 Вт');
  await page.screenshot({ path: path.join(SHOTS, '02-home-warning.png'), fullPage: false });

  // Сохранение после перезагрузки
  await page.reload();
  await page.waitForSelector('#heroTime .v');
  const st = await page.evaluate(() => JSON.parse(localStorage.getItem('avtonomnost.state.v1')));
  check(st.system.socPct === 40 && st.system.inverterW === 2000, 'настройки сохранились после перезагрузки');
  check((await page.textContent('#batPct')) === '40', 'интерфейс восстановил SOC 40%');

  // Офлайн-режим (авиарежим)
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#heroTime .v');
  check((await page.textContent('#topTitle')) === 'Автономность', 'офлайн: приложение загружается из кеша');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('.tabbar')).position === 'fixed'), 'офлайн: стили применены');
  const iconOk = await page.evaluate(() => fetch('icons/icon-192.png').then((r) => r.ok));
  check(iconOk, 'офлайн: иконки доступны');
  const deepOk = await page.goto(base + '?from=homescreen').then((r) => r && r.ok());
  check(deepOk, 'офлайн: запуск с параметрами (start_url) работает');
  await ctx.setOffline(false);

  // Редактор прибора: добавить, изменить, удалить
  await page.click('.tab[data-view="devices"]');
  await page.click('#addDeviceBtn');
  await page.waitForSelector('.sheet.is-open');
  await page.click('[data-template="0"]'); // чайник
  await page.screenshot({ path: path.join(SHOTS, '03-add-device.png') });
  await page.click('[data-dev-add]');
  check(await page.locator('#deviceList .row').count() === 11, 'добавлен прибор из шаблона');
  await page.click('#deviceList .row >> text=Электрочайник');
  await page.waitForSelector('.sheet.is-open');
  await page.fill('[data-dev-text="name"]', 'Чайник');
  await page.fill('[data-dev="cycleKWh"]', '0,2');
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '04-edit-device.png') });
  page.once('dialog', (d) => d.accept());
  await page.click('[data-dev-delete]');
  await page.waitForTimeout(450);
  check(await page.locator('#deviceList .row').count() === 10, 'прибор удалён');

  // Режим «Цикл» и длительность у телевизора
  await page.click('#deviceList [data-edit-dev="tv"]');
  await page.fill('[data-dev="durationMin"]', '120');
  await page.click('[data-close-sheet]');
  await page.waitForTimeout(450);
  const tvDur = await page.evaluate(() => JSON.parse(localStorage.getItem('avtonomnost.state.v1')).devices.find((d) => d.id === 'tv').durationMin);
  check(tvDur === 120, 'длительность работы ТВ = 120 мин');

  // Новый сценарий
  await page.click('.tab[data-view="scenarios"]');
  await page.click('#addScenarioBtn');
  await page.fill('[data-scn-name]', 'Кино');
  await page.click('[data-scn-save]');
  await page.waitForTimeout(450);
  check((await page.textContent('#scenarioList')).includes('Кино'), 'создан сценарий «Кино»');
  await page.screenshot({ path: path.join(SHOTS, '05-scenarios.png'), fullPage: true });

  // Экспорт / импорт
  await page.click('.tab[data-view="settings"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
  const exp = path.join(SHOTS, 'export.json');
  await dl.saveAs(exp);
  const expData = JSON.parse(fs.readFileSync(exp, 'utf8'));
  check(expData.app === 'avtonomnost' && expData.settings.scenarios.some((s) => s.name === 'Кино'), 'экспорт JSON содержит настройки');
  await page.screenshot({ path: path.join(SHOTS, '06-settings.png'), fullPage: true });

  page.once('dialog', (d) => d.accept());
  await page.click('#resetBtn');
  await page.waitForTimeout(300);
  let s2 = await page.evaluate(() => JSON.parse(localStorage.getItem('avtonomnost.state.v1')));
  check(s2.system.inverterW === 5000 && !s2.scenarios.some((s) => s.name === 'Кино'), 'сброс до заводских');

  page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#importInput', exp);
  await page.waitForTimeout(400);
  s2 = await page.evaluate(() => JSON.parse(localStorage.getItem('avtonomnost.state.v1')));
  check(s2.system.inverterW === 2000 && s2.scenarios.some((s) => s.name === 'Кино'), 'импорт восстановил настройки');

  // Битый файл
  const bad = path.join(SHOTS, 'bad.json');
  fs.writeFileSync(bad, '{"oops": 1}');
  await page.setInputFiles('#importInput', bad);
  await page.waitForTimeout(300);
  check((await page.textContent('#toast')).includes('Не удалось'), 'некорректный файл отклонён');

  // Справка
  await page.click('#installHelpBtn');
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '07-install-help.png') });
  await page.click('[data-close-sheet]');
  await page.click('#modelHelpBtn');
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '08-model-help.png') });
  await page.click('[data-close-sheet]');

  // Горизонтальная прокрутка на всех экранах
  for (const v of ['home', 'devices', 'scenarios', 'settings']) {
    await page.click(`.tab[data-view="${v}"]`);
    check(await noHScroll(page), `нет горизонтальной прокрутки: ${v} (390px)`);
  }
  // Обновление: сервер отдаёт sw.js с новой версией
  swOverride = '9.9.9';
  await page.click('.tab[data-view="settings"]');
  await page.click('#updateBtn');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Доступна новая версия'), null, { timeout: 15000 });
  check(true, 'новая версия обнаружена, показано «Обновить»');
  await Promise.all([page.waitForEvent('load', { timeout: 15000 }), page.click('#toast button')]);
  await page.waitForSelector('#heroTime .v', { state: 'attached' });
  check(await page.locator('#view-settings.is-active').count() === 1, 'после обновления открыт тот же раздел');
  const keys2 = await page.evaluate(() => caches.keys());
  check(keys2.length === 1 && keys2[0] === 'avtonomnost-9.9.9', 'после обновления остался только новый кеш: ' + keys2);
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('avtonomnost.state.v1')).scenarios.some((s) => s.name === 'Кино'));
  check(kept, 'пользовательские данные сохранились после обновления');
  swOverride = null;
  await ctx.close();

  // ---------- Узкий экран 320px (iPhone SE 1) и светлая тема ----------
  const ctx2 = await browser.newContext({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', userAgent: devices['iPhone SE'].userAgent });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => errors.push(e.message));
  await p2.goto(base);
  await p2.waitForSelector('#heroTime .v');
  check((await p2.textContent('#installBanner')).includes('Установите на iPhone'), 'подсказка установки показана в Safari iOS');
  await p2.screenshot({ path: path.join(SHOTS, '09-home-light-320.png'), fullPage: true });
  for (const v of ['home', 'devices', 'scenarios', 'settings']) {
    await p2.click(`.tab[data-view="${v}"]`);
    check(await noHScroll(p2), `нет горизонтальной прокрутки: ${v} (320px)`);
  }
  await p2.click('.tab[data-view="devices"]');
  await p2.click('#deviceList [data-edit-dev="dishwasher"]');
  await p2.waitForTimeout(450);
  check(await noHScroll(p2), 'нет горизонтальной прокрутки: редактор прибора (320px)');
  await p2.screenshot({ path: path.join(SHOTS, '10-dishwasher-320.png') });
  await ctx2.close();

  // ---------- Десктоп ----------
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const p3 = await ctx3.newPage();
  await p3.goto(base);
  await p3.waitForSelector('#heroTime .v');
  check(await noHScroll(p3), 'десктоп 1280px без горизонтальной прокрутки');
  await p3.screenshot({ path: path.join(SHOTS, '11-desktop.png') });
  await ctx3.close();

  check(errors.length === 0, 'ошибок в консоли нет' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  srv.close();
  console.log(failures ? `\nПровалено проверок: ${failures}` : '\nВсе проверки пройдены');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
