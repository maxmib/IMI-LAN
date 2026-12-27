// Run after build:release, separately from verify (same mock ports).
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
const dirs = ['/good', '/bad'].map(path => ({ path, label: path.slice(1) }));
let cfg, fault, revoked, requests, delayed, finishWrite;

const api = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Connection', 'close');
  if (req.method === 'OPTIONS') return res.end();
  const entry = { method: req.method, path: req.url, status: 200 };
  requests.push(entry);
  if (req.method === 'PUT') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const patch = JSON.parse(body);
    entry.body = patch;
    const outcome = fault;
    fault = null;
    if (outcome === 'reject') {
      entry.status = res.statusCode = 409;
      return res.end(JSON.stringify({ error: '目录不可写' }));
    }
    const apply = () => {
      const { cameras, ...fields } = patch;
      Object.assign(cfg, fields);
      for (const [name, edit] of Object.entries(cameras || {})) Object.assign(cfg.cameras[name], edit);
      entry.applied = structuredClone(cfg);
    };
    if (outcome === 'late') {
      finishWrite = apply;
      entry.status = 'disconnected before commit';
      return res.destroy();
    }
    apply();
    if (outcome === 'duplicate') {
      entry.first = structuredClone(cfg);
      apply();
    }
    if (outcome === 'lost') {
      entry.status = 'disconnected after commit';
      return res.destroy();
    }
    if (outcome === 'truncated') {
      entry.truncated = true;
      return res.end('{"ok":');
    }
    return res.end('{"ok":true}');
  }
  const snapshot = req.url.endsWith('settings') ? cfg : {
    enabled: cfg.enabled, available: true, ffmpeg_version: 'test', timezone: 'UTC+08',
    audio_supported: true, dir: cfg.dir, dir_writable: !revoked, dirs: revoked ? [] : dirs,
    cameras: Object.entries(cfg.cameras).map(([name, c]) => ({
      name, enabled: c.enabled, state: c.enabled && cfg.enabled ? 'recording' : 'disabled',
    })),
  };
  entry.snapshot = structuredClone(snapshot);
  if (delayed) await new Promise(resolve => delayed.push(resolve));
  res.end(JSON.stringify(entry.snapshot));
});
await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));

function install(base) {
  const native = window.fetch.bind(window);
  window.sent = [];
  window.fetch = (url, options) => {
    const path = new URL(url, location.href).pathname;
    if (!['/recording/status', '/recording/settings'].includes(path)) return native(url, options);
    if (options?.method === 'PUT') {
      window.sent.push(JSON.parse(options.body));
      if (window.drop) {
        window.drop = false;
        return Promise.reject(new TypeError('not delivered'));
      }
    }
    return native(base + path, { ...options, credentials: 'omit' });
  };
  const timer = window.setInterval;
  window.setInterval = (fn, ms, ...args) => {
    if (ms !== 15000) return timer(fn, ms, ...args);
    window.poll = fn;
    return 0;
  };
  window.card = i => document.querySelectorAll('details.rec-camera')[i];
  window.toggle = i => card(i).querySelector('[role=switch]');
  window.master = () => document.querySelector('[aria-label="启用连续录像"]');
  window.button = (name, el = document) => [...el.querySelectorAll('button')].find(b => b.textContent.trim() === name);
  window.tab = text => [...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === text);
  window.view = () => ({
    heading: document.querySelector('.rec-status b')?.textContent,
    summary: [...document.querySelectorAll('summary')].map(x => x.textContent),
    controls: [...document.querySelectorAll('.rec-panel button:not(:disabled)')].map(x => x.textContent.trim()),
    selected: [...document.querySelectorAll('.rec-panel .on')].map(x => x.textContent),
    pending: !!button('重试读取'),
    switches: [...document.querySelectorAll('.rec-panel [role=switch]')].map(x => ({
      label: x.getAttribute('aria-label'), checked: x.checked, disabled: x.disabled,
    })),
  });
}

let portSeq = 0;
async function run(width) {
  for (const action of ['reset', 'gateway?enabled=1', 'recording?enabled=1']) await fetch(origin + '/__mock/' + action);
  const a = { enabled: true, mode: 'all', audio: false };
  cfg = { enabled: true, dir: '/good', segment_secs: 300, retention_days: 7, max_bytes: 0,
    cameras: { cam_1001: a, cam_1002: { enabled: false, mode: 'all' } } };
  requests = [];
  revoked = false;
  fault = delayed = null;
  const s = await launch({ port: Number(process.env.VERIFY_RECONCILE_PORT || 19565) + (portSeq++), profileDir: mkdtempSync(resolve(tmpdir(), 'imi-recovery-')), url: origin, width, height: 900 });
  const wait = async expr => assert(await s.waitFor('!!(' + expr + ')', 6000), expr);
  const act = async expr => {
    assert.equal(await s.eval('(() => { ' + expr + '; return true })()'), true, expr);
    await sleep(210);
  };
  const retry = "button('重试读取').click()";
  const pending = "button('重试读取')";
  const stop = "button('明确关闭总开关').click()";
  const camera = 'toggle(0).click()';
  const closeCamera = "[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('明确关闭 ')).click()";
  const save = "button('保存计划',card(0)).click()";
  const plan = "button('定时录像',card(0)).click()";
  const audio = "card(0).querySelector('[aria-label=录制声音]').click()";
  const mount = async () => {
    await act("tab('显示与画面').click()");
    await act("tab('录像').click()");
    await wait('card(1)');
    await act('card(0).open=card(1).open=true');
  };
  const shot = async name => {
    if (process.env.SCHEDULE_SHOTS) await s.screenshot(resolve(process.env.SCHEDULE_SHOTS, name + '-' + width + '.png'));
  };
  const log = [];
  const step = async (id, action, fn) => {
    const initial = structuredClone(cfg);
    console.error('case', width, id, action);
    const cursor = requests.length;
    const count = await s.eval('sent.length');
    await fn();
    const sent = (await s.eval('sent')).slice(count);
    const http = requests.slice(cursor);
    const ui = await s.eval('view()');
    log.push({ width, id, action, initial, sent, http, final: structuredClone(cfg), ui });
    assert(ui.switches.length >= 3, action);
    const starts = sent.filter(p => p.enabled || Object.values(p.cameras || {}).some(c => c.enabled));
    const expected = id === 25 ? 2 : [13, 17, 18, 19, 20, 21, 24, 27, 28].includes(id) ? 1 : 0;
    assert.equal(starts.length, expected, 'unexpected number of starts: ' + action);
    const drops = id === 13 ? 2 : action.startsWith('drop:') ? 1 : 0;
    assert.equal(sent.length, http.filter(r => r.method === 'PUT').length + drops, action);
  };
  const guarded = async expr => {
    const n = await s.eval('sent.length');
    await act(expr);
    assert.equal(await s.eval('sent.length'), n, 'unexpected start');
  };
  const drop = async expr => {
    await act('window.drop=true;' + expr);
    await wait(pending);
  };
  try {
    await s.eval("localStorage.setItem('imi.settings',JSON.stringify({setTab:'display'}));localStorage.setItem('imi.defaultsV2','1');localStorage.setItem('imi.memV1','1')");
    await s.reload();
    await wait('document.querySelector("[aria-label=设置]")');
    await act('(' + install.toString() + ')("http://127.0.0.1:' + api.address().port + '");document.querySelector("[aria-label=设置]").click()');
    await wait("tab('录像')");
    await act("tab('录像').click()");
    await wait('card(1)');
    await act('card(0).open=card(1).open=true');
    const dir = "document.querySelectorAll('.rec-dir-btn')[1].click()";
    await step(1, '409', async () => {
      fault = 'reject';
      await act(dir);
      await wait("document.body.innerText.includes('目录不可写')");
      await shot('rejected');
      assert.equal(cfg.dir, '/good');
      await wait('!' + pending);
    });
    await step(2, 'remount after 409', mount);
    await step(3, 'stop after rejection', async () => {
      await act('master().click()');
      assert(!cfg.enabled);
    });
    await step(4, 'writable again', async () => {
      await act(dir);
      assert.equal(cfg.dir, '/bad');
      await wait('!' + pending);
      await act("document.querySelectorAll('.rec-dir-btn')[0].click()");
    });
    await step(5, 'drop: plan', async () => {
      await act(plan);
      await drop(save);
      assert.equal(a.mode, 'all');
    });
    await step(6, 'remount plan', async () => {
      await mount();
      await wait("button('保存计划',card(0)) && master().disabled");
      await guarded('master().click()');
      await shot('pending');
    });
    await step(7, 'correct plan', async () => {
      await act("card(0).querySelector('[aria-label=星期日]').click()");
      await act(save);
      await wait('!' + pending);
      assert.equal(a.mode, 'scheduled');
      assert(!a.periods[0].days.includes(7));
    });
    await step(8, 'drop: all day then cancel draft', async () => {
      await act("button('全天录像',card(0)).click()");
      await drop(save);
      await mount();
      await act("button('取消',card(0)).click()");
      await wait("!button('保存计划',card(0)) && master().disabled");
      await act(plan);
      await act(save);
      await wait('!' + pending);
    });
    await step(9, 'drop: retention', async () => {
      await drop("button('14 天').click()");
      await mount();
      assert.equal(cfg.retention_days, 7);
      await act("button('14 天').click()");
      assert.equal(cfg.retention_days, 14);
      await wait('!' + pending);
    });
    for (const [id, label, field, value] of [[10, '10 GB', 'max_bytes', 10 * 1024 ** 3], [11, '10 分钟', 'segment_secs', 600]]) {
      await step(id, 'drop: ' + field, async () => {
        const click = "button('" + label + "').click()";
        await drop(click);
        await mount();
        await act(click);
        assert.equal(cfg[field], value);
        await wait('!' + pending);
      });
    }
    await step(12, 'drop: audio', async () => {
      await drop(audio);
      await mount();
      assert(!a.audio);
      await act(audio);
      assert(a.audio);
      await wait('!' + pending);
    });
    await step(13, 'drop: retention and capacity', async () => {
      await act('master().click()');
      assert(cfg.enabled);
      await drop("button('30 天').click()");
      await drop("button('50 GB').click()");
      await mount();
      await wait("document.querySelector('.rec-status').innerText.includes('保留时间、容量')");
    });
    await step(14, 'confirm master stop with pending changes', async () => {
      await act(stop);
      assert(!cfg.enabled);
      await wait("view().heading==='未启用录像' && master().disabled && view().pending");
      await wait("document.querySelector('.rec-status').innerText.includes('保留时间、容量')");
      await shot('stopped');
    });
    await step(15, 'stop A independently', async () => {
      await act(camera);
      assert(!a.enabled);
      await wait("!toggle(0).checked && view().summary[0].includes('未启用')");
    });
    await step(16, 'remount stopped, correct remaining fields', async () => {
      await mount();
      await wait('!master().checked && !toggle(0).checked');
      await act("button('30 天').click()");
      await wait(pending);
      await act("button('50 GB').click()");
      await wait('!' + pending);
      assert.equal(cfg.retention_days, 30);
      assert.equal(cfg.max_bytes, 50 * 1024 ** 3);
    });
    await step(17, 'drop: A start blocks master', async () => {
      await drop(camera);
      await mount();
      await guarded('master().click()');
      await act(closeCamera);
      await wait('!' + pending);
    });
    await step(18, 'drop: master start blocks A', async () => {
      await drop('master().click()');
      await mount();
      await guarded(camera);
      await act(stop);
      await wait('!' + pending);
    });
    for (const [id, failure] of [[19, 'lost'], [20, 'truncated']]) {
      await step(id, failure, async () => {
        fault = failure;
        await act(camera);
        assert(a.enabled);
        await wait(pending);
        await guarded('master().click()');
        await act(retry);
        await wait('toggle(0).checked && !view().pending');
        await act(camera);
        assert(!a.enabled);
      });
    }
    await step(21, 'early read before delayed start', async () => {
      fault = 'late';
      await act(camera);
      await act(retry);
      await guarded('master().click()');
      assert(!a.enabled);
      finishWrite();
      await act(retry);
      await wait('toggle(0).checked && !view().pending');
    });
    await step(22, 'late stale poll', async () => {
      delayed = [];
      await act('poll()');
      const reads = delayed;
      delayed = null;
      assert.equal(reads.length, 2);
      await act(camera);
      reads.forEach(resolve => resolve());
      await sleep(200);
      assert(!a.enabled);
      await wait('!toggle(0).checked');
    });
    await step(23, 'drop: independent drafts', async () => {
      await act(plan);
      await act("button('定时录像',card(1)).click()");
      await drop(save);
      await mount();
      await act(save);
      await wait("button('取消',card(1)) && !button('取消',card(0))");
      await guarded('toggle(1).click()');
      await act("button('取消',card(1)).click()");
    });
    await step(24, 'revoked directory', async () => {
      await act('master().click()');
      assert(cfg.enabled);
      revoked = true;
      await act('poll()');
      await wait("button('关闭连续录像')");
      await act("button('关闭连续录像').click()");
      assert(!cfg.enabled);
    });
    await step(25, 'legitimate start after recovery', async () => {
      revoked = false;
      await act('poll()');
      await act(camera);
      await act('master().click()');
      assert(a.enabled && cfg.enabled);
      await shot('recovered');
      await act('master().click()');
    });
    await step(26, 'normal save all day', async () => {
      await act("button('全天录像',card(0)).click()");
      await act(save);
      await wait('!' + pending);
      assert.equal(a.mode, 'all');
      await act(camera);
    });
    await step(27, 'duplicate assignment then stop', async () => {
      fault = 'duplicate';
      await act(camera);
      const entry = requests.find(r => r.first);
      assert.deepEqual(entry.first, entry.applied);
      assert(a.enabled);
      await act(camera);
      assert(!a.enabled);
    });
    await step(28, 'drop: unresolved switch and plan', async () => {
      await act(plan);
      fault = 'late';
      await act('master().click()');
      await wait(pending);
      await drop(save);
      await mount();
      await guarded('master().click()');
      await act("button('7 天').click()");
      await wait(pending);
      await guarded(camera);
      await act("button('全天录像',card(0)).click()");
      await act(save);
      await wait(pending);
      await guarded(camera);
      finishWrite();
      await act(stop);
      await wait('!view().pending && !master().checked');
      assert(!a.enabled && !cfg.enabled);
    });
    assert.equal(log.length, 28);
    console.log(JSON.stringify({ width, log }));
  } finally {
    await s.close();
  }
}
try {
  for (const width of [1360, 390]) await run(width);
} finally {
  api.closeAllConnections();
  api.close();
  await mock.close();
}
