// Exercise ambiguous writes against a loopback HTTP server, with the upstream CDP driver.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startMock } from './mock-server.mjs';
import { launch } from './edge.mjs';

const mock = await startMock();
const origin = 'http://127.0.0.1:' + mock.webPort;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let cfg, trace, fault, errors, revoked, late, delayed, release;
const api = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  if (req.method === 'OPTIONS') return res.end();
  if (req.method === 'PUT') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const patch = JSON.parse(body);
    const outcome = fault;
    fault = null;
    const apply = () => {
      if ('enabled' in patch) cfg.enabled = patch.enabled;
      for (const [name, fields] of Object.entries(patch.cameras || {})) Object.assign(cfg.cameras[name], fields);
    };
    const row = { patch, outcome };
    trace.push(row);
    if (outcome === 'reject') {
      res.statusCode = 400;
      return res.end('rejected');
    }
    if (outcome === 'delay') {
      late = apply;
      return; // Wait for the client's actual timeout, then commit on demand.
    }
    apply();
    row.applied = structuredClone(cfg);
    if (outcome === 'lost') {
      res.setHeader('Content-Length', '11');
      res.flushHeaders();
      await sleep(35);
      return res.destroy();
    }
    if (outcome === 'truncated') return res.end('{"ok":');
    if (outcome === 'empty') return res.end('');
    if (outcome === 'invalid') return res.end('{"unexpected":true}');
    if (outcome === 'hold') await new Promise(resolve => { release = resolve; });
    return res.end('{"ok":true}');
  }
  const key = req.url.split('/').pop();
  if (errors.includes(key)) {
    res.statusCode = 503;
    return res.end('unavailable');
  }
  const snapshot = JSON.stringify(key === 'settings' ? cfg : {
    enabled: cfg.enabled, available: true, timezone: 'UTC+08', audio_supported: true,
    dir_writable: !revoked, dirs: revoked ? [] : [{ path: '/storage/mock', label: '模拟目录' }],
    cameras: Object.entries(cfg.cameras).map(([name, c]) => ({ name, ...c, state: 'idle' })),
  });
  if (delayed) await new Promise(resolve => delayed.push(resolve));
  res.end(snapshot);
});
await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));

function install(endpoint) {
  window.sent = [];
  const native = window.fetch.bind(window);
  window.fetch = (url, opt) => {
    if (opt?.method === 'PUT' && String(url).endsWith('/recording/settings')) window.sent.push(JSON.parse(opt.body));
    const path = new URL(url, location.href).pathname;
    return ['/recording/settings', '/recording/status'].includes(path)
      ? native(endpoint + path, { ...opt, credentials: 'omit' }) : native(url, opt);
  };
  const interval = window.setInterval;
  window.setInterval = (fn, ms, ...args) => {
    if (ms !== 15000) return interval(fn, ms, ...args);
    window.poll = fn;
    return 0;
  };
  window.card = i => document.querySelectorAll('details.rec-camera')[i];
  window.master = () => document.querySelector('[aria-label="启用连续录像"]');
  window.toggle = i => card(i).querySelector('[role=switch]');
  window.btn = (text, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  window.tab = text => [...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === text);
  window.openTime = (root, field) => root.querySelectorAll('.rec-time-btn')[field].click();
  window.clockCol = i => {
    const cols = document.querySelectorAll('.rec-clock-col');
    return cols[cols.length - 2 + i];
  };
  window.pickTime = (col, value) =>
    [...clockCol(col).querySelectorAll('button')].find(b => b.textContent.trim() === value).click();
}

let portSeq = 0;
async function check(width) {
  for (const action of ['reset', 'gateway?enabled=1', 'recording?enabled=1']) await fetch(origin + '/__mock/' + action);
  trace = [];
  errors = [];
  revoked = false;
  fault = delayed = null;
  const a = { enabled: false, mode: 'all' };
  const b = { enabled: false, mode: 'all' };
  cfg = { enabled: false, segment_secs: 300, retention_days: 7, max_bytes: 0, cameras: { cam_1001: a, cam_1002: b } };
  const session = await launch({ port: Number(process.env.VERIFY_OUTCOME_PORT || 19563) + (portSeq++),
    profileDir: mkdtempSync(resolve(tmpdir(), 'imi-outcomes-')), url: origin, width, height: 900 });
  const wait = async (expr, ms = 5000) => assert(await session.waitFor('!!(' + expr + ')', ms), expr);
  const act = async expr => {
    assert.equal(await session.eval('(() => {' + expr + ';return true})()'), true, expr);
    await sleep(180);
  };
  const retry = async () => {
    errors = [];
    await act("btn('重试读取').click()");
    await wait("!btn('重试读取')");
  };
  const unknown = async (kind, action) => {
    const n = trace.length;
    fault = kind;
    await act(action);
    await wait("btn('重试读取') && document.body.innerText.includes('设置结果尚未确认')", 19000);
    assert.equal(trace.length, n + 1);
  };
  const blocked = async () => {
    const n = trace.length;
    await wait('master().disabled');
    await act('master().click();toggle(1).click()');
    assert.equal(trace.length, n);
    assert(!cfg.enabled && !b.enabled);
  };
  try {
    await session.eval("localStorage.setItem('imi.settings',JSON.stringify({setTab:'display'}));localStorage.setItem('imi.defaultsV2','1');localStorage.setItem('imi.memV1','1')");
    await session.reload();
    await wait('document.querySelector("[aria-label=设置]")');
    await act('(' + install.toString() + ')("http://127.0.0.1:' + api.address().port + '");document.querySelector("[aria-label=设置]").click()');
    await wait("tab('录像')");
    await act("tab('录像').click()");
    await wait('card(1)');
    await act('card(0).open=card(1).open=true');
    fault = 'reject';
    await act('toggle(0).click()');
    assert(!a.enabled && trace.length === 1);
    await wait("!btn('重试读取') && !master().disabled");
    for (const kind of ['lost', 'truncated']) {
      await unknown(kind, 'toggle(0).click();toggle(0).click()');
      assert(a.enabled);
      await act("btn('定时录像',card(0)).click()");
      await act("openTime(card(0),1)");
      await wait("clockCol(1) && clockCol(1).querySelectorAll('button').length===12");
      await act("pickTime(0,'22')");
      await act("pickTime(1,'00')");
      await blocked();
      if (process.env.SCHEDULE_SHOTS) await session.screenshot(resolve(process.env.SCHEDULE_SHOTS, 'unknown-' + width + '.png'));
      for (const failed of [['settings', 'status'], ['status'], ['settings']]) {
        errors = failed;
        await act("btn('重试读取').click()");
        await blocked();
      }
      await retry();
      await wait("toggle(0).checked && master().disabled && btn('保存计划',card(0))");
      await act("btn('取消',card(0)).click()");
      await act('toggle(0).click()');
      assert(!a.enabled);
      await unknown(kind, 'master().click()');
      assert(cfg.enabled);
      await act("btn('明确关闭总开关').click()");
      await wait("!btn('重试读取')");
      assert(!cfg.enabled && trace.at(-1).patch.enabled === false);
    }
    await unknown('empty', 'toggle(0).click()');
    await act("[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('明确关闭 ')).click()");
    assert(!a.enabled && trace.at(-1).patch.cameras.cam_1001.enabled === false, JSON.stringify(trace.at(-1)));
    await unknown('invalid', 'toggle(0).click()');
    await retry();
    await act('toggle(0).click()');
    delayed = [];
    await act('poll()');
    const reads = delayed;
    delayed = null;
    assert.equal(reads.length, 2);
    await unknown('delay', 'toggle(0).click()');
    reads.forEach(fn => fn());
    await blocked();
    await act("btn('重试读取').click()");
    await blocked();
    assert(!a.enabled);
    await act("tab('显示与画面').click()");
    await act("tab('录像').click()");
    await wait("btn('重试读取')");
    late();
    assert(a.enabled);
    await retry();
    await wait('toggle(0).checked');
    await act('card(0).open=card(1).open=true');
    await act("btn('定时录像',card(0)).click();btn('定时录像',card(1)).click()");
    await unknown('lost', "btn('保存计划',card(0)).click()");
    assert.equal(a.mode, 'scheduled');
    await blocked();
    await retry();
    await wait("btn('保存计划',card(0)) && btn('保存计划',card(1)) && master().disabled");
    await act("btn('取消',card(0)).click();btn('取消',card(1)).click()");
    await unknown('lost', "card(0).querySelector('[aria-label=录制声音]').click()");
    assert(a.audio);
    await retry();
    fault = 'hold';
    await act('toggle(0).click()');
    await act("tab('显示与画面').click()");
    await act("tab('录像').click()");
    await wait('!master()');
    release();
    await wait('card(1)');
    assert(!a.enabled);
    await act('card(1).open=true;toggle(1).click()');
    assert(b.enabled);
    await act('toggle(1).click()');
    await act('master().click()');
    assert(cfg.enabled && !b.enabled);
    revoked = true;
    await act('poll()');
    await wait("btn('关闭连续录像')");
    await act("btn('关闭连续录像').click()");
    assert(!cfg.enabled);
    assert.equal(trace.filter(t => t.patch.enabled === true).length, 3);
    const sent = await session.eval('window.sent');
    assert.deepEqual(sent, trace.map(t => t.patch));
    console.log(JSON.stringify({ width, trace, sent, final: cfg }));
  } finally {
    await session.close();
  }
}
try {
  for (const width of [1360, 390]) await check(width);
} finally {
  api.closeAllConnections();
  api.close();
  await mock.close();
}
