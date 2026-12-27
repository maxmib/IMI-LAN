import React, { useEffect, useState } from 'react';
import { Button, Switch } from '@heroui/react';
import { useApp } from '../state/AppContext.jsx';
import { HAS_SHELL, PREFER_SD, IS_PHONE, IMI_WIN } from '../lib/platform.js';
import { copyText, maskUser } from '../lib/utils.js';
import { appVersion, ISSUES_PAGE, mirrorUrl, openExternal, openReleases, PROJECT_PAGE } from '../lib/update.js';
import {
  HAS_NATIVE_UPDATE, nativeCheck, nativeDownloadAndInstall,
  nativeInstallPending, nativeOpenUnknownSources, nativeStatus,
} from '../lib/nativeUpdate.js';
import { copyDiagnostic } from '../lib/diagnostics.js';
import { formatBytes } from '../lib/storage.js';
import { THEME_ORDER } from '../lib/theme.js';
import { useFocusTrap } from '../state/useAppFeatures.js';
import { LAYOUT_ICONS, IconRefresh } from './Icons.jsx';
import RecordingPanel from './RecordingPanel.jsx';
import { recordingSupport } from '../lib/recording.js';
import { LAYOUT_KEYS, LAYOUT_LABELS } from '../lib/layout.js';

const TABS = [
  { key: 'display', label: '显示与画面', desc: '主题、窗口布局与画面显示方式', group: '偏好与设备' },
  { key: 'recording', label: '录像', desc: '总开关、存储与每路摄像头的每周录像计划', group: '偏好与设备' },
  { key: 'playback', label: '播放与连接', desc: '后台连接、休眠策略与播放器行为', group: '偏好与设备' },
  { key: 'ptz', label: '云台', desc: '方向反转与轻点步长，仅对支持云台的机型生效', group: '偏好与设备' },
  { key: 'account', label: '账号与安全', desc: '登录账号、访问密码与设备数据管理', group: '账号与系统' },
  { key: 'about', label: '关于与更新', desc: '版本、更新检查、引擎信息与问题诊断', group: '账号与系统' },
];
const TAB_GROUPS = ['偏好与设备', '账号与系统'];
const NAV_ICONS = {
  display: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
  recording: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.4" fill="currentColor" stroke="none" /></>,
  playback: <path d="M7 5.5v13l11-6.5Z" />,
  ptz: <><path d="M12 3v18M3 12h18" /><path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></>,
  account: <><circle cx="12" cy="8" r="4" /><path d="M4 20.5c1.3-3.7 4.2-5.5 8-5.5s6.7 1.8 8 5.5" /></>,
  about: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.6v.4" /></>,
};

/**
 * HeroUI v3 switches are compound: a bare <Switch/> renders an empty field and
 * nothing visible. Always render Control + Thumb inside Content.
 */
function Toggle({ label, checked, onChange }) {
  return (
    <Switch size="sm" isSelected={!!checked} onChange={onChange} aria-label={label}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

function Card({ title, hint, className = '', children }) {
  return (
    <section className={`set-card${className ? ` ${className}` : ''}`}>
      {title && <div className="card-head"><h3>{title}</h3>{hint && <p>{hint}</p>}</div>}
      {children}
    </section>
  );
}

function Row({ label, hint, children, className = '' }) {
  return (
    <div className={`set-row${className ? ` ${className}` : ''}`}>
      <div className="row-text"><b>{label}</b>{hint && <span>{hint}</span>}</div>
      <div className="row-control">{children}</div>
    </div>
  );
}

function Field({ label, hint, className = '', children }) {
  return (
    <div className={`set-field${className ? ` ${className}` : ''}`}>
      <div className="row-text"><b>{label}</b>{hint && <span>{hint}</span>}</div>
      {children}
    </div>
  );
}

/** 安卓应用内更新：状态由原生桥（window.IMIUpdate）轮询而来。 */
function NativeUpdateControl({ st }) {
  const state = st?.state || 'idle';
  if (state === 'checking') return <span className="muted small">正在检查…</span>;
  if (state === 'downloading') {
    const pct = Math.round((st.progress || 0) * 100);
    const src = (st.source || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    return <span className="muted small">正在下载 {pct}%{src ? `（${src}）` : ''}</span>;
  }
  if (state === 'verifying') return <span className="muted small">正在校验安装包…</span>;
  if (state === 'ready') {
    return <button type="button" className="link-btn" onClick={() => nativeInstallPending()}>已打开安装界面 · 重试</button>;
  }
  if (state === 'failed') {
    if (st.kind === 'unknown_sources') {
      return <button type="button" className="link-btn" onClick={() => nativeOpenUnknownSources()}>去授权「安装未知应用」</button>;
    }
    if (st.kind === 'install') {
      return <button type="button" className="link-btn" onClick={() => nativeInstallPending()}>重试安装</button>;
    }
    if (st.kind === 'integrity' || st.kind === 'download') {
      return (
        <span>
          <button type="button" className="link-btn" onClick={() => nativeCheck(true)}>重新检查</button>
          <button type="button" className="link-btn" data-external="1" onClick={() => openReleases()}>下载页</button>
        </span>
      );
    }
    return <button type="button" className="link-btn" onClick={() => nativeCheck(true)}>重试</button>;
  }
  if (state === 'available') {
    return <button type="button" className="link-btn" onClick={() => nativeDownloadAndInstall()}>下载并安装 v{st.version}</button>;
  }
  if (state === 'uptodate') {
    return <button type="button" className="link-btn" onClick={() => nativeCheck(true)}>已是最新 · 再检查</button>;
  }
  return <button type="button" className="link-btn" onClick={() => nativeCheck(true)}>点击检查</button>;
}

export default function SettingsDrawer({ onClose, onSort, onReimport, onClear, onQuality, onTranscode, transcodeOn, onCheckUpdate, onRelogin, updateInfo, onOpenRecording }) {
  const { state, dispatch, applyTheme, toast } = useApp();
  const recording = recordingSupport();
  const tabs = TABS.filter((t) => t.key !== 'recording' || recording);
  const [tab, setTabRaw] = useState(() => {
    const saved = state.settings.setTab;
    if (saved === 'more') return 'account';
    return TABS.some((t) => t.key === saved) ? saved : 'display';
  });
  const active = tabs.find((t) => t.key === tab) || tabs[0];
  const activeKey = active.key;
  const s = state.settings;
  const patch = (p) => dispatch({ type: 'settings', patch: p });
  const setTab = (key) => { setTabRaw(key); patch({ setTab: key }); };
  useEffect(() => {
    if (state.settings.setTab === 'more') patch({ setTab: 'account' });
  }, []);
  const [pwd, setPwd] = useState({ cur: '', next: '', confirm: '', busy: false });
  const [diagnosing, setDiagnosing] = useState(false);

  // Android in-app update: poll the native bridge while the drawer is open.
  // Downloading continues in the shell even if this drawer is closed.
  const [nativeState, setNativeState] = useState(() => (HAS_NATIVE_UPDATE ? nativeStatus() : null));
  useEffect(() => {
    if (!HAS_NATIVE_UPDATE) return undefined;
    let lastKey = '';
    const tick = () => {
      const st = nativeStatus();
      const key = st ? JSON.stringify(st) : '';
      if (key !== lastKey) {
        lastKey = key;
        setNativeState(st);
      }
    };
    tick();
    const timer = setInterval(tick, 600);
    // 「安装未知应用」授权回来：文件已在校验通过，直接续上安装
    const onResume = () => {
      const st = nativeStatus();
      if (st?.state === 'failed' && st.kind === 'unknown_sources') nativeInstallPending();
      tick();
    };
    window.addEventListener('imi-resume', onResume);
    return () => {
      clearInterval(timer);
      window.removeEventListener('imi-resume', onResume);
    };
  }, []);
  const doDiagnose = async () => {
    if (diagnosing) return;
    setDiagnosing(true);
    await copyDiagnostic(state, toast);
    setDiagnosing(false);
  };
  const changePassword = async () => {
    if (pwd.busy) return;
    if (!pwd.cur) { toast('请输入当前密码', true); return; }
    if (pwd.next.length < 6) { toast('新密码至少 6 位', true); return; }
    if (pwd.next !== pwd.confirm) { toast('两次输入的新密码不一致', true); return; }
    setPwd((p) => ({ ...p, busy: true }));
    try {
      const res = await fetch('/__imi/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current: pwd.cur, next: pwd.next }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        toast(text || `修改失败（HTTP ${res.status}）`, true);
        setPwd((p) => ({ ...p, busy: false }));
        return;
      }
      setPwd({ cur: '', next: '', confirm: '', busy: false });
      toast('访问密码已修改，其它设备需要重新登录');
    } catch {
      setPwd((p) => ({ ...p, busy: false }));
      toast('修改失败，请检查网络', true);
    }
  };
  const drawerRef = React.useRef(null);
  useFocusTrap(true, drawerRef, onClose);

  // Merge display (fill/fit) + box (auto/16:9/4:3) into a single 4-way choice
  // while keeping the existing storage fields intact.
  const box = s.box || '16:9';
  const fillMode = (s.display || 'fill') === 'fill'
    ? 'fill'
    : (box === 'auto' ? 'fit-auto' : box === '4:3' ? 'fit-4:3' : 'fit-16:9');
  const setFillMode = (v) => {
    if (v === 'fill') patch({ display: 'fill' });
    else if (v === 'fit-auto') patch({ display: 'fit', box: 'auto' });
    else if (v === 'fit-4:3') patch({ display: 'fit', box: '4:3' });
    else patch({ display: 'fit', box: '16:9' });
  };
  const fillHint = {
    fill: '铺满：填满窗口不留黑边，边缘可能裁切',
    'fit-auto': '完整：保留整幅画面不裁切，随窗口自适应',
    'fit-16:9': '16:9：保留整幅画面，按 16:9 比例居中显示',
    'fit-4:3': '4:3：保留整幅画面，按 4:3 比例居中显示',
  }[fillMode];

  return (
    <div className="modal-backdrop settings-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div ref={drawerRef} className="settings-drawer" role="dialog" aria-modal="true" aria-label="设置" data-testid="settings-drawer">
        <aside className="set-side">
          <div className="side-head">
            <div className="side-logo" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.64 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.64h.01A1.7 1.7 0 0 0 10 3.08V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.36 9v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" /></svg>
            </div>
            <div className="side-title"><b>设置</b><span>IMI-LAN · v{appVersion() || '—'}</span></div>
          </div>
          <nav className="side-nav" role="tablist" aria-label="设置分类">
            {TAB_GROUPS.map((group) => {
              const list = tabs.filter((t) => t.group === group);
              if (!list.length) return null;
              return (
                <React.Fragment key={group}>
                  <div className="nav-group">{group}</div>
                  {list.map((t) => (
                    <button key={t.key} type="button" role="tab" aria-selected={activeKey === t.key}
                      data-pane={t.key} className={`nav-item${activeKey === t.key ? ' on' : ''}`}
                      onClick={() => setTab(t.key)}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{NAV_ICONS[t.key]}</svg>
                      <span>{t.label}</span>
                    </button>
                  ))}
                </React.Fragment>
              );
            })}
          </nav>
          <div className="side-foot">
            <span className={state.engineOK ? 'engine-dot ok' : 'engine-dot'} aria-hidden="true" />
            <span>{state.engineOK ? '引擎已连接' : '正在连接…'}{state.engineOK && state.engine ? ` · go2rtc ${state.engine}` : ''}</span>
          </div>
        </aside>

        <section className="set-main">
          <header className="main-head">
            <div>
              <h1>{active.label}</h1>
              <p>{active.desc}</p>
            </div>
            <div className="head-tools">
              <Button isIconOnly variant="ghost" size="sm" aria-label="关闭" onPress={onClose}>✕</Button>
            </div>
          </header>

          <div className="mobile-tabs" role="tablist" aria-label="设置分类">
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={activeKey === t.key}
                data-pane={t.key} className={`mtab${activeKey === t.key ? ' on' : ''}`} onClick={() => setTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>

          <div className="drawer-body">
            {activeKey === 'display' && <>
              <Card title="外观" hint="主题与界面缩放；自动缩放时平板为 115%，其它设备为 100%。">
                <Row label="主题模式" hint={s.theme === 'auto' ? '自动：跟随系统深色模式' : s.theme === 'light' ? '始终亮色' : '始终暗色'}>
                  <Seg label="主题模式" value={s.theme}
                    options={THEME_ORDER.map((m) => [m, { auto: '自动', light: '亮色', dark: '暗色' }[m]])}
                    onChange={applyTheme} />
                </Row>
                {!IS_PHONE && (
                  <Row label="界面缩放" hint="自动：平板默认 115%，其它设备 100%；手动选择会整体放大文字、按钮、间距和画面。">
                    <Seg label="界面缩放" value={String(s.uiScale || 0)} onChange={(v) => patch({ uiScale: Number(v) })}
                      options={[['0', '自动'], ['1', '100%'], ['1.1', '110%'], ['1.15', '115%'], ['1.25', '125%']]} />
                  </Row>
                )}
              </Card>

              <Card title="窗口与画面" hint="网格布局、画面填充方式与默认画质。">
                <Field label="窗口数量" hint="主界面同时显示的画面路数" className="desk-only">
                  <div className="layout-tiles" role="group" aria-label="窗口数量">
                    {LAYOUT_KEYS.map((key) => {
                      const Ico = LAYOUT_ICONS[key];
                      return (
                        <button key={key} type="button" className={s.layout === key ? 'on' : ''} data-layout={key}
                          onClick={() => patch({ layout: key, gridLayout: key })}>
                          <Ico size={18} /><span>{LAYOUT_LABELS[key]}</span>
                        </button>
                      );
                    })}
                  </div>
                </Field>
                <Row label="画面填充" hint={fillHint}>
                  <Seg label="画面填充" value={fillMode}
                    options={[['fill', '铺满'], ['fit-auto', '完整'], ['fit-16:9', '16:9'], ['fit-4:3', '4:3']]}
                    onChange={setFillMode} />
                </Row>
                <Row label="小窗口常显标题和工具栏" hint="关闭后仅在悬停或聚焦时显示">
                  <Toggle label="小窗口常显标题和工具栏" checked={s.pinCardControls !== false}
                    onChange={(v) => patch({ pinCardControls: v })} />
                </Row>
                <Row label="默认画质" hint="网格默认走子码流，省内存和带宽；大屏可单独覆盖">
                  <Seg label="默认画质" value={s.quality} options={[['sd', '流畅'], ['hd', '高清']]}
                    onChange={(v) => (onQuality ? onQuality(v) : patch({ quality: v }))} />
                </Row>
                {state.gateway && !HAS_SHELL && (
                  <Row label="服务端转码 H.265 → H.264" hint="仅对无法解码 H.265 的浏览器生效：NAS 实时转为 H.264；支持 H.265 的设备仍直连，不额外占用 CPU。会增加 NAS 的 CPU/内存占用。">
                    <Toggle label="服务端转码" checked={!!transcodeOn} onChange={(v) => onTranscode?.(v)} />
                  </Row>
                )}
              </Card>

              <Card title="摄像头列表" hint="主界面与侧栏中摄像头的显示顺序与过滤。">
                <Row label="过滤门铃/电池设备" hint="开启后门铃与电池供电设备不在列表中显示">
                  <Toggle label="过滤门铃/电池设备" checked={s.hideBattery !== false}
                    onChange={(v) => patch({ hideBattery: v })} />
                </Row>
                <Row label="摄像头顺序" hint="调整主界面与侧栏中的摄像头显示顺序">
                  <Button variant="outline" size="sm" onPress={onSort}>调整顺序</Button>
                </Row>
              </Card>
            </>}

            {activeKey === 'recording' && recording && (
              <RecordingPanel support={recording} onOpenFiles={onOpenRecording} />
            )}

            {activeKey === 'playback' && <>
              <Card title="后台与播放" hint="影响应用切到后台后的连接保持与播放器行为。">
                <Row label="后台保持连接" hint="切到后台后继续维持视频连接">
                  <Toggle label="后台保持连接" checked={!!s.keepAlive}
                    onChange={(v) => patch({ keepAlive: v })} />
                </Row>
                <Row label="后台 2 分钟后休眠" hint="关闭以阻止进入后台休眠">
                  <Toggle label="后台 2 分钟后休眠" checked={s.bgSleep !== false}
                    onChange={(v) => patch({ bgSleep: v })} />
                </Row>
                {HAS_SHELL && (
                  <Row label="屏幕常亮" hint="客户端运行期间保持屏幕点亮">
                    <Toggle label="屏幕常亮" checked={s.keepScreen !== false}
                      onChange={(v) => patch({ keepScreen: v })} />
                  </Row>
                )}
                {!HAS_SHELL && (
                  <Row label="MSE 播放（实验）" hint="关闭 WebRTC，只用 MSE 播放（切换后画面会自动重连）；用于对比首屏速度与延迟，如遇卡顿/延迟变大可关闭。">
                    <Toggle label="MSE 播放（实验）" checked={!!s.forceMse}
                      onChange={(v) => patch({ forceMse: v })} />
                  </Row>
                )}
              </Card>
              <Card title="时间轴" hint="影响录像回看页的时间轴刷新策略。">
                <Row label="自动刷新回看时间轴" hint="开启后每 5 分钟刷新一次；默认关闭，仍可在回看里手动刷新">
                  <Toggle label="自动刷新回看时间轴" checked={!!s.timelineAutoRefresh}
                    onChange={(v) => patch({ timelineAutoRefresh: v })} />
                </Row>
              </Card>
            </>}

            {activeKey === 'ptz' && (
              <Card title="云台控制" hint="只对支持云台的机型生效。">
                <Row label="方向反转" hint="吸顶吊装一般选「全反」">
                  <Seg label="方向反转" value={s.ptzFlip || 'none'}
                    options={[['none', '正常'], ['h', '左右反'], ['v', '上下反'], ['hv', '全反']]}
                    onChange={(v) => patch({ ptzFlip: v })} />
                </Row>
                <Row label="轻点步长" hint="按住不动会持续转；档位越大松手后多转一段">
                  <Seg label="轻点步长" value={String(s.ptzStep || 1)}
                    options={[['1', '小'], ['2', '中'], ['3', '大']]}
                    onChange={(v) => patch({ ptzStep: Number(v) })} />
                </Row>
              </Card>
            )}

            {activeKey === 'account' && <>
              <Card title="账号" hint="点击可复制当前账号与区域信息。">
                <Row label="当前账号" hint="点击右侧账号可复制 UID">
                  <button type="button" className="link-btn" onClick={() => copyText(state.user, toast)}>{maskUser(state.user)}</button>
                </Row>
                <Row label="账号区域">
                  <button type="button" className="link-btn" onClick={() => copyText(state.region, toast)}>{{ cn: '中国大陆', hk: '中国香港', de: '欧洲', i2: '印度', ru: '俄罗斯', sg: '新加坡', us: '美国' }[state.region] || state.region}</button>
                </Row>
              </Card>

              {state.gateway && !HAS_SHELL && (
                <Card title="访问密码" hint="修改后，其它已登录设备需要重新输入密码。">
                  <div className="pwd-form">
                    <div className="pwd-grid">
                      <input type="password" placeholder="当前密码" aria-label="当前密码" autoComplete="current-password"
                        value={pwd.cur} onChange={(e) => setPwd((p) => ({ ...p, cur: e.target.value }))} />
                      <input type="password" placeholder="新密码（至少 6 位）" aria-label="新密码" autoComplete="new-password"
                        value={pwd.next} onChange={(e) => setPwd((p) => ({ ...p, next: e.target.value }))} />
                      <input type="password" placeholder="确认新密码" aria-label="确认新密码" autoComplete="new-password"
                        value={pwd.confirm} onChange={(e) => setPwd((p) => ({ ...p, confirm: e.target.value }))} />
                    </div>
                    <div className="pwd-actions">
                      <Button size="sm" variant="outline" isDisabled={pwd.busy} onPress={changePassword}>修改密码</Button>
                    </div>
                  </div>
                </Card>
              )}

              <Card title="设备与数据" hint="以下操作会影响当前设备的摄像头与登录状态，请谨慎执行。" className="danger-card">
                <Row label="重新读取设备" hint="重新从米家拉取设备列表，不会清空摄像头顺序">
                  <Button variant="outline" size="sm" onPress={onReimport}><IconRefresh size={14} />重新读取设备</Button>
                </Row>
                {onRelogin && (
                  <Row label="切换账号 / 重新登录" hint="重新扫码登录米家账号">
                    <Button variant="outline" size="sm" onPress={onRelogin}>切换账号 / 重新登录</Button>
                  </Row>
                )}
                <Row label="清空所有摄像头" hint="移除全部摄像头与本地配置，不可撤销">
                  <Button variant="danger" size="sm" onPress={onClear}>清空所有摄像头</Button>
                </Row>
              </Card>
              {PREFER_SD && <p className="muted small">安卓版默认走子码流，更省电。</p>}
            </>}

            {activeKey === 'about' && <>
              <Card title="版本与更新" hint="当前运行环境与引擎连接状态。">
                <Row label="检查更新">
                  {HAS_NATIVE_UPDATE ? (
                    <NativeUpdateControl st={nativeState} />
                  ) : updateInfo?.available && IMI_WIN && updateInfo.downloadUrl ? (
                    // 桌面端：直接交给系统浏览器下载本平台安装包（Win .exe / mac .dmg，
                    // 走 gh-proxy 镜像），省掉「打开 Release 页 → 再找资产」这一步。
                    <button type="button" className="link-btn" data-external="1"
                      title={`将在浏览器中下载 ${updateInfo.downloadName || '安装包'}（镜像加速）`}
                      onClick={() => openExternal(mirrorUrl(updateInfo.downloadUrl))}>
                      下载 {updateInfo.tag}{updateInfo.downloadSize > 0 ? ` · ${formatBytes(updateInfo.downloadSize)}` : ''}
                    </button>
                  ) : updateInfo?.available ? (
                    <button type="button" className="link-btn" data-external="1" onClick={() => openReleases(updateInfo.url)}>
                      发现新版 {updateInfo.tag} · 查看
                    </button>
                  ) : updateInfo?.fallback ? (
                    <button type="button" className="link-btn" data-external="1" onClick={() => openReleases(updateInfo.url)}>
                      查看发布页
                    </button>
                  ) : (
                    <button type="button" className="link-btn" onClick={() => (onCheckUpdate ? onCheckUpdate() : toast('当前环境无法检查更新', true))}>
                      点击检查
                    </button>
                  )}
                </Row>
                {HAS_NATIVE_UPDATE && nativeState?.state === 'failed' && nativeState.detail && (
                  <p className="set-hint">{nativeState.detail}</p>
                )}
                <Row label="应用版本">
                  <span className="mono">{appVersion() || '—'}</span>
                </Row>
                <Row label="引擎状态">
                  <span className={state.engineOK ? 'engine-ok' : 'muted'}>{state.engineOK ? '已连接' : '正在连接…'}</span>
                </Row>
                <Row label="引擎版本">
                  <button type="button" className="link-btn mono" onClick={() => copyText(String(state.engine || ''), toast)}>GO2RTC {state.engine || '—'}</button>
                </Row>
              </Card>
              <Card title="支持与诊断" hint="提交问题前建议先复制诊断信息。">
                <Row label="问题诊断" hint="复制当前状态、版本与日志摘要">
                  <button type="button" className="link-btn" disabled={diagnosing} onClick={doDiagnose}>
                    {diagnosing ? '正在生成…' : '复制诊断信息'}
                  </button>
                </Row>
                <Row label="GitHub 项目">
                  <button type="button" className="link-btn" data-external="1" onClick={() => openExternal(PROJECT_PAGE)}>打开主页</button>
                </Row>
                <Row label="问题反馈">
                  <button type="button" className="link-btn" data-external="1" title="建议先复制诊断信息再提交" onClick={() => openExternal(ISSUES_PAGE)}>提交 Issue</button>
                </Row>
              </Card>
            </>}
          </div>
        </section>
      </div>
    </div>
  );
}
