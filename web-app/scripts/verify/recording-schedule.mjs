// Use the upstream CDP session. Intercept only recording API calls in this page.
import { startMock } from './mock-server.mjs';
import { launch } from './edge.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

function simulate() {
  const nativeFetch = window.fetch.bind(window);
  const cameras = { cam_1001: { enabled: false, mode: 'all' }, cam_1002: { enabled: false, audio: true } };
  const cfg = { enabled: false, retention_days: 7, segment_secs: 300, max_bytes: 0, cameras };
  const dirs = [{ path: '/storage/example', label: '录像' }];
  const state = window.sim = { cfg, dirs, errors: [], puts: [], delayed: [] };
  const interval = window.setInterval;
  window.setInterval = (fn, ms, ...args) => {
    if (ms !== 15000) return interval(fn, ms, ...args);
    state.poll = fn;
    return 0;
  };
  window.fetch = async (url, init) => {
    const path = new URL(url, location.href).pathname;
    if (!['/recording/status', '/recording/settings'].includes(path)) return nativeFetch(url, init);
    if (init?.method === 'PUT') {
      const patch = JSON.parse(init.body);
      state.puts.push(patch);
      if (state.fail) return Response.json({}, { status: 500 });
      if (state.hold) await new Promise(resolve => { state.resume = resolve; });
      if ('enabled' in patch) cfg.enabled = patch.enabled;
      for (const [k, v] of Object.entries(patch.cameras || {})) Object.assign(cameras[k], v);
      return Response.json({ ok: true });
    }
    if (state.errors.includes(path.split('/').pop())) return Response.json({}, { status: 503 });
    const response = Response.json(path.endsWith('settings') ? cfg : {
      ...cfg, dirs, timezone: 'UTC+08', audio_supported: true, available: true, dir_writable: !!dirs.length,
      cameras: Object.entries(cameras).map(([name, c]) => ({ ...c, name, state: 'idle', audio_state: 'idle' })),
    });
    if (state.delay) await new Promise(resolve => state.delayed.push(resolve));
    return response;
  };
  window.card = i => document.querySelectorAll('details.rec-camera')[i];
  window.btn = (root, label) => [...root.querySelectorAll('button')].find(x => x.textContent.trim() === label);
  window.openTime = (root, field) => root.querySelectorAll('.rec-time-btn')[field].click();
  window.clockCol = i => {
    const cols = document.querySelectorAll('.rec-clock-col');
    return cols[cols.length - 2 + i];
  };
  window.pickTime = (col, value) =>
    [...clockCol(col).querySelectorAll('button')].find(b => b.textContent.trim() === value).click();
  window.master = () => document.querySelector('[aria-label="启用连续录像"]');
  window.toggle = i => card(i).querySelector('[role=switch]');
  window.tab = text => [...document.querySelectorAll('[role=tab]')].find(x => x.textContent.trim() === text);
}

const mock = await startMock();
const url = 'http://127.0.0.1:' + mock.webPort;
let portSeq = 0;
async function scenario(width, errors) {
  for (const action of ['reset', 'gateway?enabled=1', 'recording?enabled=1']) await fetch(url + '/__mock/' + action);
  const s = await launch({ port: Number(process.env.VERIFY_SCHEDULE_PORT || 19559) + (portSeq++),
    profileDir: mkdtempSync(resolve(tmpdir(), 'imi-plan-')), url, width, height: 900 });
  try {
    const wait = async expr => assert(await s.waitFor('!!(' + expr + ')', 6000), expr);
    const act = async expr => {
      assert.equal(await s.eval('(() => { ' + expr + '; return true })()'), true, expr);
      await new Promise(resolve => setTimeout(resolve, 200));
    };
    await s.eval("localStorage.setItem('imi.settings',JSON.stringify({setTab:'display'}));localStorage.setItem('imi.defaultsV2','1');localStorage.setItem('imi.memV1','1')");
    await s.reload();
    await wait('document.querySelector("[aria-label=设置]")');
    await act('(' + simulate.toString() + ')(); document.querySelector("[aria-label=设置]").click()');
    await wait("tab('录像')");
    await act("tab('录像').click()");
    await wait('card(1)');
    await act('card(0).open=true;sim.errors=' + JSON.stringify(errors) + ';toggle(0).click()');
    await wait("btn(document,'重试读取') && toggle(0).checked");
    const edit = async i => {
      await act("btn(card(" + i + "),'定时录像').click()");
      await act("openTime(card(" + i + "),1)");
      await wait("clockCol(1) && clockCol(1).querySelectorAll('button').length===12");
      await act("pickTime(0,'22')");
      await act("pickTime(1,'00')");
    };
    await edit(0);
    await act('master().click()');
    await wait("sim.puts.length===1 && sim.cfg.cameras.cam_1001.enabled && !sim.cfg.enabled && master().disabled");
    await act("sim.errors=[];btn(document,'重试读取').click()");
    await wait("!btn(document,'重试读取') && master().disabled");
    if (process.env.SCHEDULE_SHOTS && errors.length === 2) {
      await act("card(0).scrollIntoView({block:'center'})");
      await s.screenshot(resolve(process.env.SCHEDULE_SHOTS, width + '.png'));
    }
    await act("card(1).open=true;sim.fail=true;btn(card(0),'保存计划').click()");
    await wait("btn(card(0),'保存计划') && sim.cfg.cameras.cam_1001.mode==='all'");
    await edit(1);
    await act("sim.fail=false;toggle(1).click();master().click()");
    await wait('sim.puts.length===2 && toggle(1).disabled');
    await act("sim.delay=true;sim.poll()");
    await wait('sim.delayed.length===2');
    await act("sim.delay=false;sim.hold=true;const b=btn(card(0),'保存计划');b.click();b.click()");
    await wait('sim.resume && sim.puts.length===3');
    await act('sim.hold=false;sim.resume()');
    await wait("!btn(card(0),'保存计划')");
    await act('sim.delayed.forEach(fn=>fn())');
    await wait("card(0).querySelector('summary').textContent.includes('定时') && btn(card(1),'取消')");
    await act("btn(card(1),'取消').click();master().click()");
    await wait("sim.cfg.enabled && sim.cfg.cameras.cam_1001.periods[0].end==='22:00'");
    await act("sim.errors=['status'];toggle(0).click()");
    await wait("!sim.cfg.cameras.cam_1001.enabled && btn(document,'重试读取')");
    await act('master().click()');
    await wait('!sim.cfg.enabled');
    await act("sim.errors=[];btn(document,'重试读取').click()");
    await wait('!master().disabled');
    await act('sim.hold=true;sim.resume=null;master().click()');
    await wait('sim.resume');
    await act("tab('显示与画面').click()");
    await act("tab('录像').click()");
    await wait('!master()');
    await act('sim.dirs.length=0;sim.hold=false;sim.resume()');
    await wait("btn(document,'关闭连续录像')");
    await act("btn(document,'关闭连续录像').click()");
    await wait('!sim.cfg.enabled && master().disabled');
    const puts = await s.eval('sim.puts');
    assert.deepEqual(puts.map(p => p.enabled), [undefined, undefined, undefined, true, undefined, false, true, false]);
    assert.equal(puts[2].cameras.cam_1001.mode, 'scheduled');
    assert.equal(puts[4].cameras.cam_1001.enabled, false);
    assert(!puts.some(p => p.cameras?.cam_1002));
    console.log(JSON.stringify({ width, errors, puts }));
  } finally {
    await s.close();
  }
}
try {
  for (const width of [1360, 390]) {
    for (const errors of [['status'], ['settings'], ['settings', 'status']]) await scenario(width, errors);
  }
} finally {
  await mock.close();
}
