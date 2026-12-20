import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.PLAYWRIGHT_PACKAGE || process.execPath);
const { webkit } = require('playwright');
const directory = fileURLToPath(new URL('../', import.meta.url));
const sampleXlsx = path.join(directory, 'outputs/planner-v2-standard-20261014/训练计划导入示例-V2.xlsx');

let browser, server, url;

test.before(async () => {
  server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.join(directory, pathname === '/' ? 'index.html' : pathname);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const ct = /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.png') ? 'image/png' : 'text/html';
    res.setHeader('Content-Type', ct + '; charset=utf-8');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await webkit.launch({ headless: true });
});

test.after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

async function openMobilePage(seedRoot = null, { allowCdn = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  if (!allowCdn) {
    await context.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: '', contentType: 'application/javascript' }));
  }
  if (seedRoot) {
    await context.addInitScript(root => {
      if (!localStorage.getItem('training-tracker-state')) {
        localStorage.setItem('training-tracker-state', JSON.stringify(root));
      }
    }, seedRoot);
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => d.accept());
  await page.goto(url, { waitUntil: allowCdn ? 'networkidle' : 'load' });
  await page.waitForFunction(() => window.trainingAppReady === true, { timeout: 15000 });
  return { context, page, errors };
}

test('UX1. Planner v2 renders cardio, climbing drills, recovery, instructions and exercise note without badge duplication', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: true });
  try {
    await page.locator('.mobileDock [data-tab="importer"]').click();
    await page.setInputFiles('#excelFileInput', sampleXlsx);
    await page.waitForFunction(() => (document.querySelector('#fileImportStatus')?.textContent || '').includes('已读取'), { timeout: 15000 });
    await page.locator('button[onclick="applyImportPlan()"]').click();
    await page.waitForTimeout(300);

    // Day 1: strength-cardio
    const day1 = await page.evaluate(() => ({
      badges: [...document.querySelectorAll('#badges .pill')].map(el => el.textContent.trim()),
      structuredText: document.querySelector('#workoutStructuredInfo')?.textContent || '',
      benchNote: document.querySelector('#exercises .mainCard .exercisePlanNote')?.textContent || '',
      hasFakeManualPill: [...document.querySelectorAll('#exercises .mainCard .pill')].some(p => p.textContent.trim() === '手动项目'),
      overflow: document.documentElement.scrollWidth > window.innerWidth
    }));
    assert.equal(day1.overflow, false);
    assert.equal(day1.badges.filter(b => b === 'strength-cardio').length, 1);
    assert.match(day1.structuredText, /Zone2/);
    assert.match(day1.structuredText, /今日执行说明（1项）/);
    assert.match(day1.structuredText, /今天以动作质量优先/);
    assert.match(day1.benchNote, /控制下降3秒/);
    assert.equal(day1.hasFakeManualPill, false);

    // Day 2: climbing
    await page.evaluate(() => nextWorkout());
    await page.waitForTimeout(200);
    const day2 = await page.evaluate(() => ({
      structuredText: document.querySelector('#workoutStructuredInfo')?.textContent || '',
      exercisesText: document.querySelector('#exercises')?.textContent || '',
      overflow: document.documentElement.scrollWidth > window.innerWidth
    }));
    assert.equal(day2.overflow, false);
    assert.match(day2.structuredText, /示例攀岩/);
    assert.ok(day2.structuredText.includes('条') || day2.structuredText.includes('分钟'));
    assert.doesNotMatch(day2.exercisesText, /今天不需要正式训练/);

    // Day 3: rest with recovery
    await page.evaluate(() => nextWorkout());
    await page.waitForTimeout(200);
    const day3 = await page.evaluate(() => document.querySelector('#workoutStructuredInfo')?.textContent || '');
    assert.match(day3, /今天完全休息/);
    assert.match(day3, /主动恢复/);

    // Day 4: deload-strength
    await page.evaluate(() => nextWorkout());
    await page.waitForTimeout(200);
    const day4Title = await page.locator('#exercises .mainCard [data-field="mainName"]').first().inputValue();
    assert.equal(day4Title, '暂停杠铃卧推');

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX2. Set rows follow natural top-to-bottom order, prevent iOS zoom, de-escalate delete, and avoid strikethrough on timer/anchor', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: true });
  try {
    await page.locator('.mobileDock [data-tab="importer"]').click();
    await page.setInputFiles('#excelFileInput', sampleXlsx);
    await page.waitForFunction(() => (document.querySelector('#fileImportStatus')?.textContent || '').includes('已读取'), { timeout: 15000 });
    await page.locator('button[onclick="applyImportPlan()"]').click();
    await page.waitForTimeout(300);

    // Check regular main set & dropset geometry
    const geom = await page.evaluate(() => {
      const row = document.querySelector('#exercises .mainCard .setrow');
      const label = row.querySelector('label').getBoundingClientRect();
      const lift = row.querySelector('.liftLine').getBoundingClientRect();
      const restBtn = row.querySelector('.restBtn').getBoundingClientRect();
      const delBtn = row.querySelector('.delBtn').getBoundingClientRect();
      const weightInp = row.querySelector('[data-field="weight"]');
      const weightStyle = getComputedStyle(weightInp);
      const weightRect = weightInp.getBoundingClientRect();

      const dropRow = document.querySelector('#exercises .compoundSet');
      const segs = dropRow.querySelector('.compoundSegments').getBoundingClientRect();
      const dropRest = dropRow.querySelector('.restBtn').getBoundingClientRect();

      return {
        labelTop: label.top,
        liftTop: lift.top,
        restTop: restBtn.top,
        delWidth: delBtn.width,
        weightHeight: weightRect.height,
        weightFontSize: parseFloat(weightStyle.fontSize),
        segsBottom: segs.bottom,
        dropRestTop: dropRest.top
      };
    });

    assert.ok(geom.labelTop < geom.liftTop, 'label must be above liftLine');
    assert.ok(geom.liftTop < geom.restTop, 'liftLine must be above restBtn');
    assert.ok(geom.segsBottom <= geom.dropRestTop + 2, 'dropset segments must be above restBtn');
    assert.ok(geom.weightHeight >= 40, 'weight input height >= 40px');
    assert.ok(geom.weightFontSize >= 16, 'weight input fontSize >= 16px to prevent iOS zoom');
    assert.ok(geom.delWidth < 120, 'delete button should be compact secondary control, not full-width mis-tap bar');

    // Fill weight & start rest timer on Set 1, verify no strikethrough on miniTimer or anchorCalibration
    const firstRow = page.locator('#exercises .mainCard .setrow').first();
    await firstRow.locator('[data-field="weight"]').fill('80');
    await firstRow.locator('.restBtn').click();
    await page.waitForTimeout(300);

    const doneStyles = await page.evaluate(() => {
      const row = document.querySelector('#exercises .mainCard .setrow');
      const mini = row.querySelector('.miniTimer');
      const anchorRes = row.querySelector('[data-anchor-result]');
      return {
        isDone: row.classList.contains('done'),
        rowDeco: getComputedStyle(row).textDecorationLine,
        miniDeco: getComputedStyle(mini).textDecorationLine,
        anchorDeco: getComputedStyle(anchorRes).textDecorationLine
      };
    });
    assert.equal(doneStyles.isDone, true);
    assert.equal(doneStyles.rowDeco, 'none');
    assert.equal(doneStyles.miniDeco, 'none');
    assert.equal(doneStyles.anchorDeco, 'none');

    // Active timer bar stays visible when scrolled far down & across tabs
    assert.equal(await page.locator('#activeTimerBar').isVisible(), true);
    await page.evaluate(() => window.scrollTo(0, 1400));
    await page.waitForTimeout(200);
    const barRect = await page.locator('#activeTimerBar').boundingBox();
    assert.ok(barRect && barRect.y >= 0 && barRect.y <= 10 && (barRect.y + barRect.height) <= 90, 'active timer bar stays fixed at top on scroll');

    // Test +15s, pause, resume, cross-tab visibility, and jump back
    const beforePlus = await page.locator('#activeTimerClock').textContent();
    await page.locator('#activeTimerBar button', { hasText: '+15s' }).click();
    const afterPlus = await page.locator('#activeTimerClock').textContent();
    assert.notEqual(afterPlus, beforePlus);

    await page.locator('#activeTimerToggleBtn').click();
    assert.equal(await page.locator('#activeTimerToggleBtn').textContent(), '继续');
    await page.locator('#activeTimerToggleBtn').click();
    assert.equal(await page.locator('#activeTimerToggleBtn').textContent(), '暂停');

    await page.locator('.mobileDock [data-tab="rmcalc"]').click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#activeTimerBar').isVisible(), true);
    await page.locator('#activeTimerBar button', { hasText: '定位' }).click();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#today').evaluate(el => !el.classList.contains('hidden')), true);

    await page.locator('#activeTimerBar .activeTimerClose').click();
    assert.equal(await page.locator('#activeTimerBar').isVisible(), false);

    // Warmup exercises appear before warmupInput, 2nd group starts collapsed, moduleMap hides reorder arrows by default
    const topChecks = await page.evaluate(() => {
      const exTop = document.querySelector('#warmupExercises').getBoundingClientRect().top;
      const inpTop = document.querySelector('#warmupInput').getBoundingClientRect().top;
      const groups = [...document.querySelectorAll('.warmupDisplayGroup')].map(g => g.open);
      const chipBtnsDefault = document.querySelectorAll('#moduleMap .chipTools button').length;
      return { exTop, inpTop, groups, chipBtnsDefault };
    });
    assert.ok(topChecks.exTop < topChecks.inpTop, 'warmupExercises should appear above warmupInput');
    assert.deepEqual(topChecks.groups, [true, false]);
    assert.equal(topChecks.chipBtnsDefault, 0);

    await page.locator('.moduleMapSortBtn').click();
    assert.ok(await page.locator('#moduleMap .chipTools button').count() > 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX3. Legacy v5 friend data refreshes cleanly without re-importing plan, preserving drafts, logs and IDs', async () => {
  const legacyFriendState = {
    schemaVersion: 5,
    activeProfileId: 'profile_friend',
    activeProgramId: 'prog_friend',
    profiles: {
      profile_friend: {
        profileId: 'profile_friend',
        name: '朋友旧存档',
        programs: {
          prog_friend: {
            programId: 'prog_friend',
            name: '旧版12周计划',
            source: 'excel',
            days: [
              {
                workoutId: 'wk_old_1',
                source: 'imported',
                title: '旧版上肢A',
                '训练主题': '旧版上肢A',
                '阶段': '增肌期',
                '周次': 2,
                '热身模板': '—',
                '组间休息/规则': '主项3分钟',
                exercises: [
                  {
                    exerciseId: 'ex_old_bench',
                    source: 'plan',
                    name: '杠铃卧推',
                    trackingName: '杠铃卧推',
                    originalName: '杠铃卧推',
                    sets: [
                      { setId: 'set_old_1', setNo: 1, weight: '', unit: 'kg', weightKg: 0, reps: '6', rir: '2', rest: 180 },
                      { setId: 'set_old_2', setNo: 2, weight: '', unit: 'kg', weightKg: 0, reps: '6', rir: '2', rest: 180 }
                    ]
                  }
                ]
              }
            ],
            currentIndex: 0,
            currentWorkoutId: 'wk_old_1',
            actualDates: {},
            dateAnchors: {},
            completed: {},
            currentWorkoutDrafts: {
              wk_old_1: {
                workoutId: 'wk_old_1',
                planIndex: 0,
                note: '老用户半途草稿',
                mains: [
                  {
                    exerciseId: 'ex_old_bench',
                    name: '杠铃卧推',
                    sets: [
                      { setId: 'set_old_1', setNo: 1, weight: '75', unit: 'kg', weightKg: 75, reps: '6', rir: '2', rest: 180, completed: true }
                    ]
                  }
                ],
                warmups: []
              }
            },
            workoutLogs: [
              {
                logId: 'log_old_0',
                actualDate: '2026-08-10',
                date: '2026-08-10',
                planIndex: 0,
                title: '旧版上肢A',
                status: '已完成',
                entries: [{ type: '主训练', name: '杠铃卧推', trackingName: '杠铃卧推', set: 1, weight: '72.5', weightKg: 72.5, unit: 'kg', reps: '6', rir: '2' }]
              }
            ],
            exerciseHistory: {},
            settings: { mainRest: 180, assistRest: 90 },
            startDate: '2026-08-01'
          }
        },
        exerciseTemplates: [{ id: 'tpl_friend_1', name: '杠铃卧推', category: '胸' }],
        warmupTemplates: [],
        warmupActionTemplates: [],
        rmRecords: []
      }
    },
    ui: {}
  };

  const { context, page, errors } = await openMobilePage(legacyFriendState, { allowCdn: false });
  try {
    const check = await page.evaluate(() => ({
      title: document.querySelector('#workoutTitle')?.textContent?.trim(),
      structuredHtml: document.querySelector('#workoutStructuredInfo')?.innerHTML || '',
      firstWeight: document.querySelector('#exercises .mainCard .setrow [data-field="weight"]')?.value,
      firstDone: document.querySelector('#exercises .mainCard .setrow')?.classList.contains('done'),
      firstSetId: document.querySelector('#exercises .mainCard .setrow')?.getAttribute('data-set-id'),
      logsCount: state.workoutLogs.length,
      oldLogWeight: state.workoutLogs[0].entries[0].weight,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      timerHidden: document.querySelector('#activeTimerBar')?.hidden === true
    }));

    assert.equal(check.title, '旧版上肢A');
    assert.equal(check.structuredHtml, '');
    assert.equal(check.firstWeight, '75');
    assert.equal(check.firstDone, true);
    assert.equal(check.firstSetId, 'set_old_1');
    assert.equal(check.logsCount, 1);
    assert.equal(check.oldLogWeight, '72.5');
    assert.equal(check.overflow, false);
    assert.equal(check.timerHidden, true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX4. Smart exercise swap preserves today sets/reps/RIR, groups equipment variants, and meets mobile >=44px tap targets', async () => {
  const seed = {
    schemaVersion: 6,
    activeProfileId: 'pf_swap',
    activeProgramId: 'pg_swap',
    profiles: {
      pf_swap: {
        profileId: 'pf_swap',
        name: '换动作测试',
        programs: {
          pg_swap: {
            programId: 'pg_swap',
            name: '肩胸测试计划',
            source: 'planner-v2',
            days: [
              {
                workoutId: 'wk_swap_1',
                source: 'planner-v2',
                workoutType: 'strength',
                title: '上肢肩胸日',
                '训练主题': '上肢肩胸日',
                '阶段': 'strength',
                '周次': 1,
                '热身模板': '—',
                '组间休息/规则': '按各组处方执行',
                exercises: [
                  {
                    exerciseId: 'ex_lat_raise',
                    source: 'planner-v2',
                    name: '哑铃侧平举',
                    trackingName: '哑铃侧平举',
                    originalName: '哑铃侧平举',
                    setCount: 3,
                    prescription: { repsMin: 12, repsMax: 15, rirMin: 1, rirMax: 2, restMin: 90, restMax: 90, unit: 'kg' },
                    sets: [1, 2, 3].map(n => ({
                      setId: 'lat-S' + n,
                      setNo: n,
                      setType: 'working',
                      prescriptionDefined: true,
                      targetRepsMin: 12,
                      targetRepsMax: 15,
                      targetRirMin: 1,
                      targetRirMax: 2,
                      targetRestMin: 90,
                      targetRestMax: 90,
                      weight: '',
                      unit: 'kg',
                      reps: '',
                      rir: '',
                      rest: 90
                    }))
                  }
                ],
                activities: [],
                instructions: []
              }
            ],
            currentIndex: 0,
            currentWorkoutId: 'wk_swap_1',
            actualDates: {},
            dateAnchors: {},
            completed: {},
            currentWorkoutDrafts: {},
            workoutLogs: [
              {
                logId: 'log_prior_1',
                actualDate: '2026-11-10',
                title: '上次练肩',
                entries: [
                  { type: '主训练', name: '器械侧平举', trackingName: '器械侧平举', set: 1, setType: 'working', weight: '35', weightKg: 35, unit: 'kg', reps: '12', rir: '2' },
                  { type: '主训练', name: '哑铃侧平举', trackingName: '哑铃侧平举', set: 1, setType: 'working', weight: '10', weightKg: 10, unit: 'kg', reps: '12', rir: '2' }
                ]
              }
            ],
            exerciseHistory: {},
            settings: { mainRest: 180, assistRest: 90 },
            startDate: '2026-11-01'
          }
        },
        exerciseTemplates: [
          { id: 't_db_lat', name: '哑铃侧平举', trackName: '哑铃侧平举', category: '肩', sets: [{ reps: '15', rir: '1', rest: 60 }] },
          { id: 't_mac_lat', name: '器械侧平举', trackName: '器械侧平举', category: '肩', sets: [{ reps: '8', rir: '3', rest: 120 }] },
          { id: 't_sm_lat', name: '史密斯侧平举', trackName: '史密斯侧平举', category: '肩', sets: [{ reps: '10', rir: '2', rest: 90 }] },
          { id: 't_cb_lat', name: '绳索单边侧平举', trackName: '绳索单边侧平举', category: '肩', sets: [{ reps: '10', rir: '2', rest: 60 }] },
          { id: 't_bb_bp', name: '杠铃卧推', trackName: '杠铃卧推', category: '胸', sets: [{ reps: '5', rir: '2', rest: 180 }] },
          { id: 't_db_bp', name: '上斜哑铃卧推', trackName: '上斜哑铃卧推', category: '胸', sets: [{ reps: '8', rir: '2', rest: 120 }] }
        ],
        warmupTemplates: [],
        warmupActionTemplates: [],
        rmRecords: []
      }
    },
    ui: {}
  };

  const { context, page, errors } = await openMobilePage(seed, { allowCdn: false });
  try {
    // Open swap modal from 哑铃侧平举 card
    await page.locator('#exercises .cardQuickSwitchBtn').first().click();
    await page.waitForTimeout(200);

    const modalCheck = await page.evaluate(() => {
      const title = document.querySelector('#exerciseTemplateModalTitle')?.textContent?.trim();
      const recSection = document.querySelector('#exerciseTemplateList .pickerSection')?.textContent || '';
      const equipBtns = [...document.querySelectorAll('.equipChip')].map(b => ({
        text: b.textContent.trim(),
        h: Math.round(b.getBoundingClientRect().height),
        fs: parseFloat(getComputedStyle(b).fontSize)
      }));
      const variantBtns = [...document.querySelectorAll('.pickerVariantBtn')].map(b => ({
        text: b.textContent.trim(),
        h: Math.round(b.getBoundingClientRect().height),
        fs: parseFloat(getComputedStyle(b.querySelector('b')).fontSize)
      }));
      const groupHeads = [...document.querySelectorAll('.pickerGroupHead')].map(el => el.textContent.trim());
      return { title, recSection, equipBtns, variantBtns, groupHeads, overflow: document.documentElement.scrollWidth > window.innerWidth };
    });

    assert.equal(modalCheck.overflow, false);
    assert.match(modalCheck.title, /换动作｜哑铃侧平举/);
    assert.match(modalCheck.recSection, /器械侧平举/);
    assert.match(modalCheck.recSection, /史密斯侧平举/);
    assert.match(modalCheck.recSection, /绳索单边侧平举/);
    assert.match(modalCheck.recSection, /上次 35kg×12/);
    assert.ok(!modalCheck.recSection.includes('哑铃侧平举'), 'current exercise excluded from swap recommendations');
    assert.ok(modalCheck.groupHeads.some(t => t.includes('卧推') && t.includes('2个变式')), 'bench variants grouped under 卧推');
    assert.ok(modalCheck.equipBtns.every(b => b.h >= 44 && b.fs >= 14), 'equipment chips >=44px tall and >=14px font');
    assert.ok(modalCheck.variantBtns.every(b => b.h >= 48 && b.fs >= 15), 'variant buttons >=48px tall and >=15px font');

    // Filter by 绳索 and verify only 绳索单边侧平举 matches
    await page.locator('.equipChip', { hasText: '绳索' }).click();
    await page.waitForTimeout(100);
    const cableText = await page.locator('#exerciseTemplateList').textContent();
    assert.match(cableText, /绳索单边侧平举/);
    assert.doesNotMatch(cableText, /史密斯侧平举/);

    // Reset filter to 全部 and pick 器械侧平举 (whose template only has 1 set × 8 reps RIR 3!)
    await page.locator('.equipChip', { hasText: '全部' }).click();
    await page.waitForTimeout(100);
    await page.locator('.pickerVariantBtn', { hasText: '器械侧平举' }).first().click();
    await page.waitForTimeout(250);

    // Verify today's 3 sets, setIds, reps=12, rir=1, rest=90, originalName are 100% preserved, AND weight prefilled to 35kg!
    const afterSwap = await page.evaluate(() => {
      const card = document.querySelector('#exercises .mainCard');
      const rows = [...card.querySelectorAll('.setrow')];
      return {
        name: card.querySelector('[data-field="mainName"]')?.value,
        origHint: card.querySelector('.originalNameHint')?.textContent?.trim(),
        origVisible: getComputedStyle(card.querySelector('.originalNameHint')).display !== 'none',
        setCount: rows.length,
        setIds: rows.map(r => r.getAttribute('data-set-id')),
        reps: rows.map(r => r.querySelector('[data-field="reps"]')?.value),
        rirs: rows.map(r => r.querySelector('[data-field="rir"]')?.value),
        weights: rows.map(r => r.querySelector('[data-field="weight"]')?.value),
        rests: rows.map(r => r.querySelector('input[type="range"]')?.value),
        planSummary: card.querySelector('.planSummary')?.textContent?.trim(),
        logsLen: state.workoutLogs.length
      };
    });

    assert.equal(afterSwap.name, '器械侧平举');
    assert.equal(afterSwap.origHint, '原计划：哑铃侧平举');
    assert.equal(afterSwap.origVisible, true);
    assert.equal(afterSwap.setCount, 3, 'today 3 sets must be preserved (not overwritten by template 1 set)');
    assert.deepEqual(afterSwap.setIds, ['lat-S1', 'lat-S2', 'lat-S3'], 'stable setIds preserved');
    assert.deepEqual(afterSwap.reps, ['12', '12', '12'], 'today reps preserved');
    assert.deepEqual(afterSwap.rirs, ['1', '1', '1'], 'today RIR preserved');
    assert.deepEqual(afterSwap.rests, ['90', '90', '90'], 'today rest preserved');
    assert.equal(afterSwap.weights[0], '35', 'first set refreshes weight reference to new exercise history');
    assert.equal(afterSwap.logsLen, 1, 'old logs untouched');

    // Reload and confirm swap persists cleanly
    await page.reload();
    await page.waitForFunction(() => window.trainingAppReady === true);
    assert.equal(await page.locator('#exercises .mainCard [data-field="mainName"]').first().inputValue(), '器械侧平举');
    assert.equal(await page.locator('#exercises .mainCard .setrow').count(), 3);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX5. Fresh browser with empty exerciseTemplates still populates swap picker read-only from plan', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: false });
  try {
    assert.equal(await page.evaluate(() => ensureExerciseTemplates().length), 0);
    await page.locator('#exercises .cardQuickSwitchBtn').first().click();
    await page.waitForTimeout(200);
    const count = await page.locator('#exerciseTemplateList .pickerVariantBtn').count();
    const listText = await page.locator('#exerciseTemplateList').textContent();
    assert.ok(count >= 8, 'expected plan-derived exercises on fresh launch, got ' + count);
    assert.doesNotMatch(listText, /暂无匹配动作/);
    // Pick first recommended swap and verify today sets count preserved
    const beforeSets = await page.locator('#exercises .mainCard').first().locator('.setrow').count();
    await page.locator('#exerciseTemplateList .pickerVariantBtn').first().click();
    await page.waitForTimeout(200);
    const afterSets = await page.locator('#exercises .mainCard').first().locator('.setrow').count();
    assert.equal(afterSets, beforeSets);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX6. Settings 3-theme switcher (obsidian / editorial / instrument) persists without touching training state', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: false });
  try {
    const beforeRoot = await page.evaluate(() => localStorage.getItem('training-tracker-state'));
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'obsidian');

    // Open Settings via mobile dock and switch to 日光纸感 (editorial)
    await page.locator('.mobileDock [data-tab="settings"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-theme-choice="editorial"]').click();
    await page.waitForTimeout(100);

    const editorialState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      stored: localStorage.getItem('training-tracker-ui-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      rootAfter: localStorage.getItem('training-tracker-state'),
      overflow: document.documentElement.scrollWidth > window.innerWidth
    }));
    assert.equal(editorialState.theme, 'editorial');
    assert.equal(editorialState.stored, 'editorial');
    assert.equal(editorialState.bg, 'rgb(244, 243, 239)');
    assert.equal(editorialState.rootAfter, beforeRoot, 'theme switch must never touch training-tracker-state');
    assert.equal(editorialState.overflow, false);

    // Use 一键换肤 cycle button -> instrument
    await page.locator('#cycleThemeBtn').click();
    await page.waitForTimeout(100);
    const instrumentState = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    }));
    assert.equal(instrumentState.theme, 'instrument');
    assert.equal(instrumentState.bg, 'rgb(13, 14, 17)');
    assert.equal(instrumentState.accent, '#ff5a1f');

    // Reload and verify instrument persists immediately
    await page.reload();
    await page.waitForFunction(() => window.trainingAppReady === true);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'instrument');
    assert.equal(await page.evaluate(() => localStorage.getItem('training-tracker-state')), beforeRoot);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX7. Completed set auto-collapses to compact summary, preserves anchor, expands on tap for edits, and restores collapsed', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: false });
  try {
    const firstCard = page.locator('#exercises .mainCard').first();
    const firstRow = firstCard.locator('.setrow').first();

    // Before completion: liftLine visible, setDoneSummary hidden
    const beforeH = await firstRow.evaluate(el => Math.round(el.getBoundingClientRect().height));
    assert.equal(await firstRow.locator('.liftLine').isVisible(), true);
    assert.ok(beforeH > 120, 'uncompleted set should show full inputs, got ' + beforeH);

    // Fill weight & reps, complete set 1
    await firstRow.locator('[data-field="weight"]').fill('80');
    await firstRow.locator('[data-field="reps"]').fill('10');
    await firstRow.locator('[data-field="rir"]').fill('3');
    await firstRow.locator('.restBtn').click();
    await page.waitForTimeout(200);

    const collapsed = await page.evaluate(() => {
      const card = document.querySelector('#exercises .mainCard');
      const rows = [...card.querySelectorAll('.setrow')];
      const r1 = rows[0], r2 = rows[1];
      const summary = r1.querySelector(':scope > .setDoneSummary');
      const lift = r1.querySelector(':scope > .liftLine');
      const anchor = r1.querySelector(':scope > .anchorCalibration');
      const bar = card.querySelector(':scope > .exerciseProgressBar');
      return {
        r1Done: r1.classList.contains('done'),
        r1Expanded: r1.classList.contains('doneExpanded'),
        summaryVisible: summary ? getComputedStyle(summary).display !== 'none' : false,
        summaryText: summary ? summary.textContent.trim() : '',
        liftHidden: lift ? getComputedStyle(lift).display === 'none' : false,
        anchorVisible: anchor ? getComputedStyle(anchor).display !== 'none' : false,
        r1H: Math.round(r1.getBoundingClientRect().height),
        r2Current: r2 ? r2.classList.contains('isCurrentSet') : false,
        progress: bar ? bar.getAttribute('data-progress') : ''
      };
    });

    assert.equal(collapsed.r1Done, true);
    assert.equal(collapsed.r1Expanded, false);
    assert.equal(collapsed.summaryVisible, true);
    assert.match(collapsed.summaryText, /80 kg × 10/);
    assert.match(collapsed.summaryText, /RIR 3/);
    assert.equal(collapsed.liftHidden, true, 'completed set inputs auto-collapse');
    assert.equal(collapsed.anchorVisible, true, 'Set 1 e1RM anchor stays visible');
    assert.ok(collapsed.r1H < beforeH - 50, `collapsed height (${collapsed.r1H}) should shrink significantly from ${beforeH}`);
    assert.equal(collapsed.r2Current, true, 'Set 2 becomes active next working set');
    assert.match(collapsed.progress, /^1\//);

    // Tap collapsed summary bar to expand and edit weight -> live updates summary
    await firstRow.locator(':scope > .setDoneSummary').click();
    await page.waitForTimeout(100);
    assert.equal(await firstRow.locator('[data-field="weight"]').isVisible(), true);
    await firstRow.locator('[data-field="weight"]').fill('82.5');
    await page.waitForTimeout(100);
    assert.match(await firstRow.locator(':scope > .setDoneSummary').textContent(), /82\.5 kg × 10/);

    // Tap summary bar again to fold back up
    await firstRow.locator(':scope > .setDoneSummary').click();
    await page.waitForTimeout(100);
    assert.equal(await firstRow.locator('[data-field="weight"]').isVisible(), false);

    // Reload -> Set 1 restores collapsed with edited 82.5 kg × 10
    await page.evaluate(() => pauseTimer());
    await page.reload();
    await page.waitForFunction(() => window.trainingAppReady === true);
    const reloadedRow = page.locator('#exercises .mainCard').first().locator('.setrow').first();
    assert.equal(await reloadedRow.locator(':scope > .setDoneSummary').isVisible(), true);
    assert.equal(await reloadedRow.locator('[data-field="weight"]').isVisible(), false);
    assert.match(await reloadedRow.locator(':scope > .setDoneSummary').textContent(), /82\.5 kg × 10/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX8. Timer completion popup shows exercise, overdue duration, top z-index, and iPhone Shortcuts sync works without touching training state', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: false });
  try {
    const beforeRoot = await page.evaluate(() => localStorage.getItem('training-tracker-state'));
    await page.evaluate(() => {
      window.__launchedShortcuts = [];
      window.__openShortcutUrl = url => window.__launchedShortcuts.push(url);
    });

    // Complete Set 1 -> auto-sync is OFF by default so no automatic shortcut launch
    const firstRow = page.locator('#exercises .mainCard').first().locator('.setrow').first();
    await firstRow.locator('.restBtn').click();
    await page.waitForTimeout(150);

    const barCheck = await page.evaluate(() => {
      const bar = document.getElementById('activeTimerBar');
      const sysBtn = document.getElementById('activeTimerSystemBtn');
      const rect = sysBtn.getBoundingClientRect();
      return {
        barVisible: !bar.hidden,
        launchedCount: window.__launchedShortcuts.length,
        btnRight: Math.round(rect.right),
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    });
    assert.equal(barCheck.barVisible, true);
    assert.equal(barCheck.launchedCount, 0, 'auto-sync must default to OFF');
    assert.ok(barCheck.btnRight <= 390, 'system timer button fits cleanly in 390px');
    assert.equal(barCheck.overflow, false);

    // Manual tap on 闹钟 button sends remaining seconds to 逐日倒计时
    await page.locator('#activeTimerSystemBtn').click();
    const manualUrls = await page.evaluate(() => window.__launchedShortcuts.slice());
    assert.equal(manualUrls.length, 1);
    assert.ok(manualUrls[0].startsWith('shortcuts://run-shortcut?name=' + encodeURIComponent('逐日倒计时') + '&input=text&text='), manualUrls[0]);

    // Switch away to Settings before timer finishes, then simulate returning 35 seconds after rest ended
    await page.locator('.mobileDock [data-tab="settings"]').click();
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      activeTimerContext.endAt = Date.now() - 35000;
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(100);

    const popup = await page.evaluate(() => {
      const mask = document.getElementById('timerConfirmMask');
      const dock = document.querySelector('.mobileDock');
      return {
        shown: mask.classList.contains('show'),
        maskZ: parseInt(getComputedStyle(mask).zIndex, 10),
        dockZ: parseInt(getComputedStyle(dock).zIndex, 10),
        title: document.getElementById('timerConfirmTitle').textContent.trim(),
        overdueVisible: !document.getElementById('timerConfirmOverdue').classList.contains('hidden'),
        overdueText: document.getElementById('timerConfirmOverdue').textContent.trim(),
        jumpText: document.getElementById('timerConfirmJumpBtn').textContent.trim()
      };
    });
    assert.equal(popup.shown, true);
    assert.ok(popup.maskZ > popup.dockZ, 'timer confirm modal must render above mobileDock');
    assert.match(popup.title, /第1组 · 休息结束/);
    assert.equal(popup.overdueVisible, true);
    assert.match(popup.overdueText, /已超时 00:3[56]/);
    assert.equal(popup.jumpText, '去下一组');

    // Click 去下一组 -> closes modal, switches back to Today, and ACTUALLY scrolls Set 2 into viewport (not stuck at y=0!)
    await page.locator('#timerConfirmJumpBtn').click();
    await page.waitForTimeout(420);
    const jumpState = await page.evaluate(() => {
      const set2 = document.querySelectorAll('#exercises .mainCard')[0].querySelectorAll('.setrow')[1];
      const r = set2.getBoundingClientRect();
      return {
        modalShown: document.getElementById('timerConfirmMask').classList.contains('show'),
        todayHidden: document.getElementById('today').classList.contains('hidden'),
        scrollY: Math.round(window.pageYOffset || document.documentElement.scrollTop || 0),
        set2Top: Math.round(r.top),
        set2Bottom: Math.round(r.bottom),
        vh: window.innerHeight
      };
    });
    assert.equal(jumpState.modalShown, false);
    assert.equal(jumpState.todayHidden, false);
    assert.ok(jumpState.scrollY > 100, 'should scroll down to Set 2 instead of staying at top, got scrollY=' + jumpState.scrollY);
    assert.ok(jumpState.set2Top >= 20 && jumpState.set2Top < jumpState.vh - 80, `Set 2 should land inside viewport, got top=${jumpState.set2Top}, vh=${jumpState.vh}`);

    // Enable auto-sync in Settings, customize shortcut name, test 5s sync, verify training-tracker-state untouched
    const rootBeforeSettings = await page.evaluate(() => localStorage.getItem('training-tracker-state'));
    await page.locator('.mobileDock [data-tab="settings"]').click();
    await page.waitForTimeout(120);
    await page.locator('#iosShortcutNameInput').fill('健身闹钟');
    await page.locator('#iosShortcutNameInput').dispatchEvent('change');
    await page.locator('#iosShortcutAutoToggle').check();
    await page.locator('#testIosShortcutBtn').click();

    const afterSettings = await page.evaluate(() => ({
      urls: window.__launchedShortcuts.slice(),
      root: localStorage.getItem('training-tracker-state'),
      prefs: localStorage.getItem('training-tracker-timer-prefs')
    }));
    assert.equal(afterSettings.root, rootBeforeSettings, 'timer prefs must never touch training-tracker-state');
    assert.equal(afterSettings.urls.at(-1), 'shortcuts://run-shortcut?name=%E5%81%A5%E8%BA%AB%E9%97%B9%E9%92%9F&input=text&text=5');

    // Switch back to Today and complete Set 2 -> auto-sync fires automatically!
    await page.locator('.mobileDock [data-tab="today"]').click();
    await page.waitForTimeout(120);
    const secondRow = page.locator('#exercises .mainCard').first().locator('.setrow').nth(1);
    await secondRow.locator('.restBtn').click();
    await page.waitForTimeout(120);
    const autoUrls = await page.evaluate(() => window.__launchedShortcuts.slice());
    assert.equal(autoUrls.length, 3);
    assert.match(autoUrls[2], /^shortcuts:\/\/run-shortcut\?name=%E5%81%A5%E8%BA%AB%E9%97%B9%E9%92%9F&input=text&text=\d+$/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('UX9. Settings shows one-time update red dot cleared on first tap, expands What\'s New, and opens visual guide image', async () => {
  const { context, page, errors } = await openMobilePage(null, { allowCdn: false });
  try {
    const beforeRoot = await page.evaluate(() => localStorage.getItem('training-tracker-state'));

    // Before first visit to Settings: red dot on Settings dock button is visible
    const initialDot = await page.evaluate(() => {
      const dot = document.querySelector('.mobileDock [data-tab="settings"] [data-settings-update-dot]');
      return { exists: !!dot, hidden: dot ? dot.hidden : true, visible: dot ? getComputedStyle(dot).display !== 'none' : false };
    });
    assert.equal(initialDot.exists, true);
    assert.equal(initialDot.hidden, false);
    assert.equal(initialDot.visible, true);

    // Tap Settings ONCE -> red dot clears immediately, What's New card opens, training state untouched
    await page.locator('.mobileDock [data-tab="settings"]').click();
    await page.waitForTimeout(150);

    const afterFirstVisit = await page.evaluate(() => ({
      dotHidden: document.querySelector('.mobileDock [data-tab="settings"] [data-settings-update-dot]').hidden,
      whatsNewOpen: document.getElementById('settingsWhatsNewCard').open,
      rootAfter: localStorage.getItem('training-tracker-state'),
      seenKey: localStorage.getItem('training-tracker-seen-update'),
      overflow: document.documentElement.scrollWidth > window.innerWidth
    }));
    assert.equal(afterFirstVisit.dotHidden, true, 'one tap on Settings clears the red dot');
    assert.equal(afterFirstVisit.whatsNewOpen, true, 'What\'s New expands on first Settings visit');
    assert.equal(afterFirstVisit.rootAfter, beforeRoot, 'seen marker must never touch training-tracker-state');
    assert.equal(afterFirstVisit.seenKey, '20261220-shortcut-install-1');
    assert.equal(
      await page.locator('#installIosShortcutBtn').getAttribute('href'),
      'https://www.icloud.com/shortcuts/7ce443fb7f6e46dc88e6ed968d21eda1'
    );
    assert.equal(afterFirstVisit.overflow, false);

    // Tap 图文指引 pill -> opens guide modal with BOTH real iPhone screenshot & 4-step infographic loaded
    await page.locator('#openShortcutGuideBtn').click();
    await page.waitForTimeout(300);
    const guideImgs = await page.evaluate(() => {
      const modal = document.getElementById('iosShortcutGuideModal');
      const imgs = [...modal.querySelectorAll('.shortcutGuideModalImg')].map(img => ({
        src: img.getAttribute('src'),
        complete: img.complete,
        w: img.naturalWidth,
        h: img.naturalHeight
      }));
      return { shown: modal.classList.contains('show'), imgs };
    });
    assert.equal(guideImgs.shown, true);
    assert.equal(guideImgs.imgs.length, 2);
    assert.ok(guideImgs.imgs.every(i => i.complete && i.w >= 400), JSON.stringify(guideImgs.imgs));

    // Reload -> red dot stays hidden permanently, and second visit to Settings starts with What's New folded
    await page.reload();
    await page.waitForFunction(() => window.trainingAppReady === true);
    assert.equal(await page.evaluate(() => document.querySelector('.mobileDock [data-tab="settings"] [data-settings-update-dot]').hidden), true);
    await page.locator('.mobileDock [data-tab="settings"]').click();
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => document.getElementById('settingsWhatsNewCard').open), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
