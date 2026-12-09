// End-to-end smoke test in a real browser (Playwright, Chromium).
// Serves the repo with a tiny static server, then walks the main flow and checks the
// v7 bugs stay fixed. Uses the built assets: run ./build.sh first.
// Usage: node tests/e2e/smoke.cjs [--shots <dir>]
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

const root = path.resolve(__dirname, '..', '..');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.map': 'application/json' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const steps = [];
const step = async (name, fn) => { await fn(); steps.push(name); console.log(`✓ ${name}`); };

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/index.html`;
  const browser = await chromium.launch();
  const errors = [];
  const watch = page => {
    page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|fonts\.g/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    // No network beyond the local server: fonts and the Uniandes API are blocked here.
    page.route(url => !url.toString().startsWith(base.replace('/index.html', '')), r => r.abort());
  };
  const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: path.join(shotsDir, name) }); };
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(page);
    await page.goto(base);

    await step('first visit shows the program picker with three programs', async () => {
      assert.equal(await page.locator('.program-card').count(), 3);
      await shot(page, 'e2e-01-picker.png');
    });
    await step('choosing IMEC shows its 2026 pensum (8 semesters) and the route choice', async () => {
      await page.click('.program-card[data-program="imec"]');
      assert.equal(await page.locator('.psem').count(), 8);
      assert.ok(await page.locator('text=Elige la ruta').isVisible());
      await page.click('[data-action="route:set"][data-route="precalculo"]');
      assert.ok(await page.locator('.pblock[data-key="MATE1201"]').isVisible(), 'Precálculo route shows MATE 1201');
    });
    await step('tapping blocks adds them to next semester; tapping again removes', async () => {
      assert.ok(await page.locator('.pblock.is-locked[data-key="IMEC1543"]').count(), 'Estática needs Precálculo in this route');
      for (const code of ['MATE1201', 'ISIS1221', 'IMEC1505', 'QUIM1103']) await page.click(`.pblock[data-key="${code}"]`);
      assert.equal(await page.locator('.pblock.is-selected').count(), 4);
      assert.ok(await page.locator('.side .tray-item >> text=QUIM 1104').count(), 'Química brings its corequisite QUIM 1104');
      await page.click('.pblock[data-key="QUIM1103"]');
      assert.equal(await page.locator('.pblock.is-selected').count(), 3);
      await shot(page, 'e2e-02-pensum.png');
    });
    await step('a group block offers its options', async () => {
      await page.click('.pblock[data-key^="grp:CPO1"]');
      assert.ok(await page.locator('#pensum-info >> text=IMEC 2203').isVisible());
      await page.keyboard.press('Escape');
    });
    await step('demo data loads from the search dialog', async () => {
      await page.click('.tray-bar [data-action="search:open"]');
      await page.click('[data-action="demo:load"]');
      await page.waitForSelector('.toast >> text=Datos demo cargados');
    });
    await step('generator shows a gallery of conflict-free options; picking one and "Usar" keeps it', async () => {
      await page.click('.nav [data-view="horario"]');
      await page.click('#hz-toolbar [data-action="gen:run"]');
      await page.waitForSelector('#hz-genbar >> text=horarios sin choques');
      assert.ok(await page.locator('#gen-strip [data-action="gen:pick"]').count() >= 10);
      await page.click('#gen-strip [data-action="gen:pick"][data-i="2"]');
      await page.waitForSelector('#hz-genbar >> text=Usar la opción 3');
      await page.selectOption('[data-change="gen:sort"]', 'end');
      await page.waitForSelector('#hz-genbar >> text=Usar la opción 1');
      await shot(page, 'e2e-03-generator.png');
      await page.click('[data-action="gen:use"]');
      assert.ok(await page.locator('.cal-block').count() > 0);
    });
    await step('"¿Qué cabe aquí?" survives hovering its options (v7 bug)', async () => {
      const col = await page.$('.cal-col[data-di="0"]');
      const box = await col.boundingBox();
      await page.mouse.click(box.x + 20, box.y + 30);
      await page.waitForSelector('#slot-popup');
      const opt = await page.$('#slot-popup .menu-item');
      if (opt) { await opt.hover(); await page.waitForTimeout(150); assert.ok(await page.$('#slot-popup'), 'popup still open after hover'); }
      await page.click('#slot-popup [data-action="busy:slot"]');
      await page.waitForSelector('.toast >> text=marcado como ocupado');
      assert.ok(await page.locator('.cal-col[data-di="0"] >> text=Ocupado').count(), 'busy hour drawn on Monday');
      await page.locator('.toast', { hasText: 'marcado como ocupado' }).locator('text=Deshacer').click();
    });
    await step('preferences: free days and busy hours are edited in one place', async () => {
      await page.click('#hz-toolbar [data-action="rules:open"]');
      await page.click('#rules [data-action="rule:day"][data-day="Viernes"]');
      assert.equal(await page.getAttribute('#rules [data-day="Viernes"]', 'aria-pressed'), 'true');
      await page.selectOption('#rules select[name="day"]', 'Jueves');
      await page.click('#rules form[data-submit="busy:add"] button');
      assert.ok(await page.locator('#rules >> text=Obligatorio').count());
      await page.keyboard.press('Escape');
    });
    await step('undo after "No incluir" brings the course back (v7 bug)', async () => {
      const card = page.locator('.course-card', { has: page.locator('text=Cálculo Diferencial') }).first();
      await card.hover();
      await card.locator('[data-action="course:skip"]').click();
      assert.ok(await card.locator('text=No incluida').isVisible());
      await page.click('#hz-toolbar [data-action="undo"]');
      const again = page.locator('.course-card', { has: page.locator('text=Cálculo Diferencial') }).first();
      assert.ok(!(await again.locator('text=No incluida').count()), 'course is included again');
    });
    await step('opening a course shows its combinations and previews them', async () => {
      await page.click('.course-card [data-action="course:focus"][data-key="MATE1203"]');
      await page.hover('.opt-row >> nth=1');
      await page.waitForTimeout(120);
      await shot(page, 'e2e-04-course.png');
      await page.click('[data-action="course:close"]');
    });
    await step('the calendar draws only the next step of a course (never magistral and complementaria options together)', async () => {
      await page.click('.course-card [data-action="course:focus"][data-key="QUIM1103"]');
      await page.waitForTimeout(150);
      const kinds = await page.$$eval('#cal-grid [data-action="cal:option"]', els => [...new Set(els.map(e => /Complementaria/.test(e.title) ? 'comp' : 'mag'))]);
      assert.ok(kinds.length <= 1, `options of one kind at a time, got ${kinds}`);
      await page.click('[data-action="course:close"]');
    });
    await step('custom dialogs replace prompt(): rename a draft', async () => {
      await page.click('#hz-toolbar [data-action="draft:menu"]');
      await page.click('[data-action="draft:rename"]');
      await page.fill('[data-dialog-value]', 'Plan A');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#hz-toolbar >> text=Plan A');
    });
    await step('Exportar lists the NRCs of the current schedule', async () => {
      await page.click('.nav [data-view="exportar"]');
      // Views change inside a View Transition, so wait for the new view to be in the DOM.
      await page.waitForSelector('#view-exportar:not([hidden]) td.font-mono');
      assert.ok(await page.locator('#view-exportar td.font-mono').count() > 0);
      await shot(page, 'e2e-05-exportar.png');
    });
    await step('Exportar: "Agregar al calendario" downloads weekly events (.ics)', async () => {
      await page.click('[data-action="export:ics"]');
      await page.fill('#ics-start', '2027-01-25');
      await page.fill('#ics-end', '2027-05-22');
      await page.fill('#ics-recess', '2027-03-24');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('dialog[open] button[value="ok"]')]);
      assert.match(dl.suggestedFilename(), /\.ics$/);
      const text = fs.readFileSync(await dl.path(), 'utf8');
      assert.ok((text.match(/BEGIN:VEVENT/g) || []).length >= 3, 'one event per meeting');
      assert.match(text, /RRULE:FREQ=WEEKLY;WKST=MO;BYDAY=[A-Z,]+;UNTIL=20270523T045959Z/);
      await page.waitForSelector('.toast >> text=clases semanales');
    });
    await step('state survives a reload', async () => {
      await page.reload();
      await page.click('.nav [data-view="horario"]');
      await page.waitForSelector('#hz-toolbar >> text=Plan A');
      await page.waitForSelector('#view-horario:not([hidden]) .cal-block');
    });

    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(p2);
    await p2.goto(base);
    await step('history: marking Física 2 also marks its prerequisite Física 1, not corequisites', async () => {
      await p2.click('.program-card[data-program="fisica"]');
      await p2.click('[data-action="pensum:mode"][data-mode="history"] >> nth=0');
      await p2.click('.pblock[data-key="FISI1528"]');
      await p2.waitForSelector('.toast >> text=FISI 1528 aprobada');
      const marked = await p2.$$eval('.pblock.is-marked', els => els.map(e => e.dataset.key).sort());
      assert.deepEqual(marked, ['FISI1518', 'FISI1528']);
    });
    await step('history: un-marking Física 1 also un-marks Física 2, and Deshacer restores both', async () => {
      await p2.click('.pblock[data-key="FISI1518"]');
      assert.equal(await p2.locator('.pblock.is-marked').count(), 0);
      await p2.locator('.toast', { hasText: 'sin marcar' }).locator('text=Deshacer').click();
      assert.equal(await p2.locator('.pblock.is-marked').count(), 2);
      for (const k of ['MATE1214', 'CCOM1100']) await p2.click(`.pblock[data-key="${k}"]`);
      await p2.click('.btn:has-text("Listo")');
    });
    await step('plan: passed courses are muted, locked ones show what is missing', async () => {
      assert.ok(await p2.locator('.pblock.is-passed[data-key="FISI1518"]').count());
      assert.ok(await p2.locator('.pblock.is-locked[data-key="MATE1207"]').count(), 'Cálculo Vectorial needs Álgebra Lineal');
      await p2.click('.pblock[data-key="FISI3515"]');
      await p2.waitForSelector('dialog[open] >> text=FISI 1548 · FISI 2507 · FISI 2605');
      await p2.click('dialog[open] [data-value=""]');
    });
    await step('plan: adding Física Moderna brings its corequisite Ondas y Fluidos', async () => {
      await p2.click('.pblock[data-key="FISI1548"]');
      await p2.waitForSelector('.toast >> text=correquisito FISI 1538');
      assert.ok(await p2.locator('.pblock.is-selected[data-key="FISI1538"]').count());
    });
    await step('"Sugerir mi semestre" fills up to the credit target in plan order', async () => {
      await p2.click('[data-action="pensum:suggest"]');
      await p2.waitForSelector('.toast >> text=Sugerimos');
      const total = await p2.$$eval('.side .tray-item', els => els.length);
      assert.ok(total >= 4);
      await shot(p2, 'e2e-07-plan-states.png');
    });
    await step('"¿Cuándo me gradúo?" lays out the rest of the pensum, starting with next semester', async () => {
      await p2.click('[data-action="plan:open"] >> nth=0');
      await p2.waitForSelector('dialog[open] #plan-end');
      assert.ok(await p2.locator('dialog[open] .plan-sem').count() >= 4);
      assert.ok(await p2.locator('dialog[open] .plan-sem >> nth=0').locator('text=tu elección').count(), 'the first semester is what was chosen');
      const before = await p2.textContent('#plan-end');
      for (let i = 0; i < 6; i++) await p2.click('dialog[open] [data-action="plan:credits"][data-delta="1"]');
      const after = await p2.textContent('#plan-end');
      assert.ok(after <= before, `24 cr per semester ends ${after}, 18 ends ${before}`);
      await shot(p2, 'e2e-11-plan.png');
      await p2.click('dialog[open] [data-action="dialog:close"]');
    });

    // ─── Sharing between two browsers (no server) ───
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctxA.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.replace('/index.html', '') });
    const ana = await ctxA.newPage(); watch(ana);
    let link = '';
    await step('sharing: Ana copies a link to her schedule', async () => {
      await ana.goto(base);
      await ana.click('.program-card[data-program="imec"]');
      await ana.click('.tray-bar [data-action="search:open"]');
      await ana.click('[data-action="demo:load"]');
      await ana.click('.nav [data-view="horario"]');
      await ana.click('#hz-toolbar [data-action="gen:run"]');
      await ana.click('[data-action="gen:use"]');
      await ana.click('.nav [data-view="amigos"]');
      await ana.waitForSelector('#view-amigos:not([hidden]) #share-name');
      await ana.fill('#share-name', 'Ana');
      await ana.press('#share-name', 'Tab');
      await ana.click('[data-action="share:copy"]');
      await ana.waitForSelector('.toast >> text=Link copiado');
      link = await ana.evaluate(() => navigator.clipboard.readText());
      assert.match(link, /#ver=z[A-Za-z0-9_-]+$/);
      assert.ok(link.length < 2000, `link length ${link.length}`);
    });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const juan = await ctxB.newPage(); watch(juan);
    await step('sharing: a friend opens the link, sees Ana\'s week and overlays it', async () => {
      await juan.goto(base);
      await juan.click('.program-card[data-program="imec"]');
      await juan.click('.tray-bar [data-action="search:open"]');
      await juan.click('[data-action="demo:load"]');
      await juan.click('.nav [data-view="horario"]');
      await juan.click('#hz-toolbar [data-action="gen:run"]');
      await juan.click('#gen-strip [data-action="gen:pick"][data-i="4"]');
      await juan.click('[data-action="gen:use"]');
      await juan.goto(link);
      await juan.waitForSelector('dialog[open] >> text=Horario de Ana');
      await shot(juan, 'e2e-08-share-dialog.png');
      await juan.click('dialog[open] button[value="overlay"]');
      await juan.waitForSelector('#view-horario:not([hidden]) .ghost-block');
      assert.ok(await juan.locator('#cal-hint >> text=En gris: Ana').count());
      await shot(juan, 'e2e-09-overlay.png');
    });
    await step('sharing: Amigos shows Ana, free time in common and classes in common', async () => {
      await juan.click('.nav [data-view="amigos"]');
      await juan.waitForSelector('#view-amigos:not([hidden]) >> text=Huecos en común');
      assert.ok(await juan.locator('#view-amigos .card >> text=Ana').count());
      assert.ok(await juan.locator('#view-amigos .bg-emerald-100').count() > 0, 'free windows drawn');
      assert.ok(await juan.locator('#view-amigos >> text=Con Ana').count());
      await shot(juan, 'e2e-10-amigos.png');
    });
    await step('sharing: "Armar juntos" finds sections for both and applies them', async () => {
      await juan.click('[data-action="together:friend"]');
      await juan.click('[data-action="together:course"][data-code="MATE1203"]');
      await juan.click('[data-action="together:run"]');
      await juan.waitForSelector('[data-action="together:apply"]');
      await juan.click('[data-action="together:apply"] >> nth=0');
      await juan.waitForSelector('.toast >> text=Secciones aplicadas');
    });
    await ctxA.close(); await ctxB.close();

    // ─── Seat alerts, against a mocked Uniandes API ───
    const ctxW = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pw = await ctxW.newPage(); watch(pw);
    let seats = 0;
    await pw.route(/ofertadecursos\.uniandes\.edu\.co\/api\/courses/, r => r.fulfill({
      status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify([{ nrc: '99999', class: 'MATE', course: '1203', section: '1', title: 'CALCULO DIFERENCIAL', term: '202710', ptrm: '1', campus: 'Campus Principal', credits: '3', maxenrol: '30', enrolled: String(30 - seats), seatsavail: String(seats), instructors: [{ name: 'Profesora Demo' }], schedules: [{ l: 'L', i: 'I', time_ini: '0700', time_fin: '0820', classroom: 'ML_101' }] }]),
    }));
    await step('seat alerts: a full section gets a bell; when a seat opens, the page says so', async () => {
      await pw.goto(base);
      await pw.click('.program-card[data-program="imec"]');
      await pw.click('[data-action="route:set"][data-route="calculo"]');
      await pw.click('.pblock[data-key="MATE1203"]');
      await pw.click('.nav [data-view="horario"]');
      await pw.click('[data-action="course:focus"][data-key="MATE1203"] >> nth=0');
      await pw.waitForSelector('#view-horario >> text=Sin cupos');
      await pw.click('[data-action="watch:toggle"] >> nth=0');
      await pw.waitForSelector('.toast >> text=Te avisamos si se abre cupo');
      await pw.waitForSelector('#watch-btn');
      seats = 2;
      await pw.click('#watch-btn');
      await pw.click('#watch-pop [data-action="watch:check"]');
      await pw.waitForSelector('.toast >> text=Se abrió cupo en MATE 1203');
      assert.ok(await pw.locator('#watch-btn .bell-dot').count(), 'the bell shows the open section');
      await shot(pw, 'e2e-12-seat-alert.png');
    });
    await step('search by code: Enter and the Buscar button search without closing the dialog', async () => {
      await pw.click('.nav [data-view="pensum"]');
      await pw.click('[data-action="search:open"] >> nth=0');
      await pw.waitForSelector('#search-q');
      await pw.fill('#search-q', 'MATE1203');
      await pw.press('#search-q', 'Enter');
      await pw.waitForSelector('#search-results .card');
      assert.ok(await pw.evaluate(() => document.getElementById('dlg').open), 'the dialog stays open');
      await pw.fill('#search-q', 'MATE 1203');
      await pw.click('[data-action="search:submit"]');
      await pw.waitForSelector('#search-results .card');
      assert.ok(await pw.evaluate(() => document.getElementById('dlg').open), 'the dialog stays open');
      await pw.keyboard.press('Escape');
    });
    await ctxW.close();

    // ─── CBU search and large results, against a mocked Uniandes API ───
    const ctxC = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pc = await ctxC.newPage(); watch(pc);
    const asked = [];
    const cb = (nrc, prefix, num, title) => ({ nrc: String(nrc), class: prefix, course: num, section: '1', title, credits: '2', maxenrol: '30', enrolled: '5', seatsavail: '25', term: '202710', ptrm: '1', campus: 'Campus Principal', instructors: [{ name: 'X' }], schedules: [{ m: 'M', time_ini: '0900', time_fin: '1020', classroom: 'C_1' }] });
    await pc.route(/ofertadecursos\.uniandes\.edu\.co\/api\/courses/, r => {
      const u = new URL(r.request().url()); const prefix = u.searchParams.get('prefix'); const name = u.searchParams.get('nameInput');
      asked.push(prefix || name);
      let body = [];
      if (prefix === 'CBCA') body = [cb(1, 'CBCA', '1092', 'MÚSICA Y SOCIEDAD'), cb(2, 'CBCA', '1123', 'HISTORIA DEL ARTE')];
      else if (prefix === 'CBPC') body = [cb(3, 'CBPC', '1056', 'PENSAMIENTO CIENTÍFICO')];
      else if (name === 'QUIM1103') body = [cb(7, 'QUIM', '1103', 'QUIMICA')];
      else if (name === 'QUIM1104') body = [{ ...cb(10850, 'QUIM', '1104', 'LABORATORIO DE QUIMICA'), section: '10', term: '202710', schedules: [{ j: 'J', time_ini: '0630', time_fin: '0920' }] }, { ...cb(10850, 'QUIM', '1104', 'LABORATORIO DE QUIMICA'), section: '10', term: '202620', schedules: [{ i: 'I', time_ini: '0800', time_fin: '1050' }] }];
      else if (name === 'Arte') body = Array.from({ length: 160 }, (_, i) => cb(100 + i, 'ARTE', String(1000 + i), `CURSO ${i}`));
      r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    });
    await step('CBU search: "CBU música" asks the CBU prefixes and lists only matching courses', async () => {
      await pc.goto(base);
      await pc.click('.program-card[data-program="imec"]');
      await pc.click('[data-action="search:open"] >> nth=0');
      await pc.fill('#search-q', 'CBU música');
      await pc.press('#search-q', 'Enter');
      await pc.waitForSelector('#search-results .card');
      assert.equal(await pc.locator('#search-results .card').count(), 1);
      assert.ok(await pc.locator('#search-results >> text=Música Y Sociedad').count() || await pc.locator('#search-results >> text=Música y Sociedad').count());
      for (const p of ['CBCC', 'CBCO', 'CBPC', 'CBCA']) assert.ok(asked.includes(p), `asked prefix ${p}`);
    });
    await step('a large result asks first; cancelling leaves the dialog open (no loop), accepting keeps the results', async () => {
      await pc.fill('#search-q', 'Arte');
      await pc.press('#search-q', 'Enter');
      await pc.waitForSelector('.dlg-text');
      await pc.click('.dlg-foot >> text=Cancelar');
      await pc.waitForSelector('#search-q');
      assert.equal(await pc.locator('.dlg-text').count(), 0, 'no second confirmation');
      await pc.press('#search-q', 'Enter');
      await pc.waitForSelector('.dlg-text');
      await pc.click('.dlg-foot >> text=Cargar todas');
      await pc.waitForSelector('#search-results .card');
    });
    await step('search: adding Química from the search also adds its lab QUIM1104', async () => {
      await pc.fill('#search-q', 'QUIM1103');
      await pc.press('#search-q', 'Enter');
      await pc.waitForSelector('#search-results [data-action="search:add"][data-code="QUIM1103"]');
      await pc.click('#search-results [data-action="search:add"][data-code="QUIM1103"]');
      await pc.waitForSelector('.toast >> text=con su correquisito');
      await pc.waitForFunction(() => { try { const b = JSON.parse(localStorage.getItem('bannerScheduleBuilderState_v1')).basket.map(x => x.code); return b.includes('QUIM1103') && b.includes('QUIM1104'); } catch { return false; } }, null, { timeout: 5000 });
    });
    await step('Civil and Física: tapping Química also adds its lab QUIM1104', async () => {
      for (const program of ['civil', 'fisica']) {
        await pc.evaluate(() => localStorage.clear());
        await pc.goto(base);
        await pc.click(`.program-card[data-program="${program}"]`);
        await pc.click('.pblock[data-key="QUIM1103"]');
        await pc.waitForSelector('.toast >> text=correquisito');
        await pc.waitForFunction(() => { try { const b = JSON.parse(localStorage.getItem('bannerScheduleBuilderState_v1')).basket.map(x => x.code); return b.includes('QUIM1103') && b.includes('QUIM1104'); } catch { return false; } }, null, { timeout: 5000 });
        // The API sends every term; the lab must come from the latest one (Thursday), not last semester's (Wednesday).
        await pc.waitForFunction(() => { try { const l = JSON.parse(localStorage.getItem('bannerScheduleBuilderState_v1')).sections.filter(x => x.code === 'QUIM1104'); return l.length === 1 && l[0].term === '202710' && l[0].schedules[0].days[0] === 'Jueves'; } catch { return false; } }, null, { timeout: 5000 });
      }
    });
    await step('the lab is shown attached to Química, and removing Química removes it', async () => {
      await pc.evaluate(() => localStorage.clear());
      await pc.goto(base);
      await pc.click('.program-card[data-program="civil"]');
      await pc.click('.pblock[data-key="QUIM1103"]');
      await pc.waitForFunction(k => JSON.parse(localStorage.getItem(k)).basket.length === 2, 'bannerScheduleBuilderState_v1');
      await pc.click('.nav [data-view="horario"]');
      await pc.waitForSelector('.course-card');
      const cards = await pc.$$eval('.course-card', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
      assert.equal(cards.length, 2);
      assert.ok(/laboratorio/i.test(cards[0]) && /Química/.test(cards[0]), `parent first, mentioning its lab: ${cards[0]}`);
      assert.ok(/Va con Química/.test(cards[1]), `lab second, attached: ${cards[1]}`);
      const dots = await pc.$$eval('.course-card button[data-action="course:focus"] > span:first-child', els => els.map(e => e.style.background));
      assert.equal(dots[0], dots[1], 'same colour');
      await pc.click('.nav [data-view="pensum"]');
      await pc.click('.pblock[data-key="QUIM1103"]');
      await pc.waitForFunction(k => JSON.parse(localStorage.getItem(k)).basket.length === 0, 'bannerScheduleBuilderState_v1');
    });
    await step('a Química added before the lab existed gets QUIM1104 once, and a lab you remove stays removed', async () => {
      const KEY = 'bannerScheduleBuilderState_v1';
      const basket = () => pc.evaluate(k => JSON.parse(localStorage.getItem(k)).basket.map(x => x.code), KEY);
      await pc.evaluate(() => localStorage.clear());
      await pc.goto(base);
      await pc.click('.program-card[data-program="civil"]');
      await pc.click('.pblock[data-key="QUIM1103"]');
      await pc.waitForFunction(k => JSON.parse(localStorage.getItem(k)).basket.length === 2, KEY);
      // Old state: Química alone, nothing remembered about its lab.
      await pc.evaluate(k => { const s = JSON.parse(localStorage.getItem(k)); s.basket = s.basket.filter(b => b.code !== 'QUIM1104'); s.profile.coreqDone = []; localStorage.setItem(k, JSON.stringify(s)); }, KEY);
      await pc.reload();
      await pc.waitForSelector('.toast >> text=correquisito de una materia');
      assert.deepEqual((await basket()).sort(), ['QUIM1103', 'QUIM1104']);
      // The student removes the lab on purpose: it must not come back.
      await pc.evaluate(k => { const s = JSON.parse(localStorage.getItem(k)); s.basket = s.basket.filter(b => b.code !== 'QUIM1104'); localStorage.setItem(k, JSON.stringify(s)); }, KEY);
      await pc.reload();
      await pc.waitForTimeout(800);
      assert.deepEqual(await basket(), ['QUIM1103']);
    });
    await ctxC.close();

    const phone = await browser.newContext({ ...devices['iPhone 13'] });
    const pp = await phone.newPage(); watch(pp);
    await pp.goto(base);
    await step('phone: pensum in two columns with the bottom tab bar', async () => {
      await pp.click('.program-card[data-program="civil"]');
      assert.ok(await pp.locator('.tabbar').isVisible());
      assert.ok(!(await pp.locator('.rail').isVisible()));
      const widths = await pp.$$eval('.psem:first-child .pblock', els => els.map(e => Math.round(e.getBoundingClientRect().width)));
      assert.ok(widths.length >= 2 && widths[0] > 120, 'blocks fill two columns');
      const overflow = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `no horizontal page scroll (overflow ${overflow}px)`);
      await shot(pp, 'e2e-06-phone.png');
    });
    await step('Civil: choosing an emphasis narrows the emphasis electives to its courses', async () => {
      await pp.selectOption('[data-change="emphasis:set"]', 'infra');
      await pp.click('[data-action="pensum:info"][data-key="slot:civil:enf-o:1"]');
      await pp.waitForSelector('#pensum-info >> text=ICYA 3801');
      assert.equal(await pp.locator('#pensum-info >> text=ICYA 3802').count(), 0, 'not another emphasis');
      await pp.keyboard.press('Escape');
    });
    assert.deepEqual(errors, [], 'no console errors');
    console.log(`\n${steps.length} steps passed, no console errors.`);
  } catch (e) {
    console.error('\n✗ ' + (e.message || e));
    if (errors.length) console.error('console errors:\n' + errors.join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
