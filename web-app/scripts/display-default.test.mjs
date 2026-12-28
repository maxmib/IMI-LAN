// 首登读取设备重试 & 默认画面填充（完整）回归测试。
// storage.js 是纯模块可直接 import；Modals.jsx 含 JSX，沿用仓库做法做源码静态断言，
// 另有 verify/run.mjs 的浏览器场景覆盖真实重试路径。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SETTINGS, initialSettings, migrateLegacySettings } from '../src/lib/storage.js';
import { isMaskedUser } from '../src/lib/utils.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const modalsSource = read('../src/components/Modals.jsx');
const cameraGridSource = read('../src/components/CameraGrid.jsx');
const settingsDrawerSource = read('../src/components/SettingsDrawer.jsx');

function withStorage(data, fn) {
  const saved = globalThis.localStorage;
  const map = new Map(Object.entries(data));
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
  try {
    return fn(map);
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
}

test('DEFAULT_SETTINGS: 画面填充默认是完整（fit + auto），不是 16:9', () => {
  assert.equal(DEFAULT_SETTINGS.display, 'fit');
  assert.equal(DEFAULT_SETTINGS.box, 'auto');
});

test('migrateLegacySettings: 旧默认 fit + 16:9 一次性迁移为完整，保留其它设置', () => {
  withStorage({
    'imi.settings': JSON.stringify({ display: 'fit', box: '16:9', theme: 'dark', layout: '2x2' }),
    'imi.defaultsV2': '1',
  }, (map) => {
    migrateLegacySettings();
    const saved = JSON.parse(map.get('imi.settings'));
    assert.equal(saved.box, 'auto');
    assert.equal(saved.display, 'fit');
    assert.equal(saved.theme, 'dark', '其它用户设置不能被覆盖');
    assert.equal(map.get('imi.defaultsV3'), '1');
  });
});

test('migrateLegacySettings: 用户显式选择铺满/4:3 或已是完整时不改动', () => {
  for (const seed of [
    { display: 'fill', box: '16:9' },
    { display: 'fit', box: '4:3' },
    { display: 'fit', box: 'auto' },
  ]) {
    withStorage({
      'imi.settings': JSON.stringify(seed),
      'imi.defaultsV2': '1',
    }, (map) => {
      migrateLegacySettings();
      assert.deepEqual(JSON.parse(map.get('imi.settings')), seed);
      assert.equal(map.get('imi.defaultsV3'), '1');
    });
  }
});

test('migrateLegacySettings: 已完成 defaultsV3 的安装不再重复迁移', () => {
  withStorage({
    'imi.settings': JSON.stringify({ display: 'fit', box: '16:9' }),
    'imi.defaultsV2': '1',
    'imi.defaultsV3': '1',
    'imi.memV1': '1',
  }, (map) => {
    migrateLegacySettings();
    assert.equal(JSON.parse(map.get('imi.settings')).box, '16:9', '用户之后手动选回 16:9 应被尊重');
  });
});

test('initialSettings: 无存储时得到完整模式', () => {
  withStorage({}, () => {
    const s = initialSettings();
    assert.equal(s.display, 'fit');
    assert.equal(s.box, 'auto');
  });
});

test('CameraGrid / SettingsDrawer: 缺省回退值与新默认一致（fit + auto）', () => {
  assert.match(cameraGridSource, /state\.settings\.box \|\| 'auto'/);
  assert.match(cameraGridSource, /\(state\.settings\.display \|\| 'fit'\) === 'fit'/);
  assert.match(settingsDrawerSource, /const box = s\.box \|\| 'auto';/);
  assert.match(settingsDrawerSource, /\(s\.display \|\| 'fit'\) === 'fill'/);
});

test('AddCameraModal: 首次登录读设备对 404/空列表/5xx/网络异常做多轮延时重试', () => {
  const start = modalsSource.indexOf('const beginPicker = async');
  const end = modalsSource.indexOf('const poll = async', start);
  assert.ok(start >= 0 && end > start, '未找到 beginPicker');
  const body = modalsSource.slice(start, end);
  assert.match(body, /const RETRY_DELAYS = \[0, 1500, 2000, 3000, 3000\]/, '缺少逐轮延时的重试计划');
  assert.match(body, /if \(res\.status === 404\)/, '404（无设备）必须进入重试而不是直接报错');
  assert.match(body, /500 \|\| res\.status === 502 \|\| res\.status === 503/, '5xx 必须重试');
  assert.match(body, /if \(!sources\.length\)/, '空 sources 必须重试');
  assert.match(body, /setPickStatus\(`登录成功，正在读取设备…（第 \$\{attempt\} 次重试）`\)/, '重试期间需更新状态文案（首次重试为第 1 次）');
});

test('isMaskedUser: 识别网关打码 uid，真实 uid 不误判', () => {
  assert.equal(isMaskedUser('12****90'), true);
  assert.equal(isMaskedUser('****'), true);
  assert.equal(isMaskedUser('1234567890'), false);
  assert.equal(isMaskedUser(''), false);
  assert.equal(isMaskedUser(undefined), false);
});

test('AddCameraModal: restarting 阶段的打码 uid 不得当账号读取设备或落库', () => {
  // 网关 /qr/status 在 state=restarting 时把 user 打码成 ab****yz；若前端把它
  // 当 preferredUser 去请求 /api/xiaomi?id=...，引擎只会返回 no token for user 500，
  // 重试多少轮都失败（PR #46 首登仍失败的根因）。
  assert.match(modalsSource, /if \(st\.state === 'done'\)/, 'poll 仅在 done 状态进入 beginPicker，restarting 继续轮询');
  assert.match(modalsSource, /const preferred = isMaskedUser\(st\.user\) \? '' : \(st\.user \|\| ''\);/, 'done 返回打码 uid 时回退为用户列表解析');
  assert.match(modalsSource, /let uid = preferredUser && !isMaskedUser\(preferredUser\) \? preferredUser : '';/, 'beginPicker 拒绝打码 preferredUser');
  assert.match(modalsSource, /if \(!value \|\| isMaskedUser\(value\)\) return;/, 'rememberUser 不持久化打码 uid');
  assert.match(modalsSource, /uid = uid \|\| prev;/, 'uid 回退使用过滤后的本地存储');
});
