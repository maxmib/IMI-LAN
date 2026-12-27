import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Switch } from '@heroui/react';
import RecordingSchedule from './RecordingSchedule.jsx';
import { blocksRecordingStart, dropSavedDrafts, mergeIntent, coherentSnapshot, rejectsWrite, remainingIntent } from '../lib/recordingDrafts.js';
import { useApp } from '../state/AppContext.jsx';
import { formatBytes } from '../lib/storage.js';
import { recordingPatch } from '../lib/recordingPatch.js';
import {
  fetchRecordingSettings,
  fetchRecordingStatus,
  recordingStateText,
  saveRecordingSettings,
} from '../lib/recording.js';

const SEG_OPTIONS = [[60, '1 分钟'], [300, '5 分钟'], [600, '10 分钟'], [1800, '30 分钟']];
const RET_OPTIONS = [[1, '1 天'], [3, '3 天'], [7, '7 天'], [14, '14 天'], [30, '30 天']];
const CAP_OPTIONS = [[0, '不限'], [10, '10 GB'], [50, '50 GB'], [100, '100 GB'], [200, '200 GB']];
const GIB = 1024 ** 3;

function Toggle({ label, checked, onChange, disabled = false }) {
  return (
    <Switch size="sm" isSelected={!!checked} isDisabled={disabled} onChange={onChange} aria-label={label}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}

function Seg({ value, options, onChange, label, disabled = false }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" disabled={disabled} className={value === v ? 'on' : ''}
          onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

function lastSeg(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || p || '';
}

// A remounted panel must wait for an earlier save to the same gateway.
const pendingWrites = new Map();
// Survive settings tab changes. A failed PUT response is not a negative acknowledgement.
const unsettled = new Map();
const drafts = new Map();

export default function RecordingPanel(props) {
  const { support } = props;
  const key = `${support?.base || ''}|${support?.desktop ? 'd' : 'g'}`;
  return <RecordingSession key={key} {...props} />;
}

function RecordingSession({ support, onOpenFiles }) {
  const { toast, state } = useApp();
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const base = support.base;
  const [plans, setPlans] = useState(() => drafts.get(base) || {});
  useEffect(() => {
    if (Object.values(plans).some(Boolean)) drafts.set(base, plans);
    else drafts.delete(base);
  }, [base, plans]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(() => unsettled.has(base));
  const generation = useRef(0);
  const writing = useRef(false);
  const mounted = useRef(false);

  // A read belongs to one endpoint and one generation. Never merge half a snapshot.
  const reload = useCallback(async (quiet = false, written = null) => {
    const id = ++generation.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      await pendingWrites.get(base)?.catch(() => {});
      if (id !== generation.current) return false;
      const intent = unsettled.get(base);
      setUnconfirmed(!!intent);
      const [st, se] = await Promise.all([
        fetchRecordingStatus({ base }, controller.signal),
        fetchRecordingSettings({ base }, controller.signal),
      ]);
      if (id !== generation.current || intent !== unsettled.get(base)) return false;
      if (intent && !coherentSnapshot(st, se)) {
        if (!quiet) setError('两项读取结果不一致，请重新读取。');
        return false;
      }
      // Show the actual configuration even if a requested change never reached the gateway.
      const pending = intent && remainingIntent(intent, st, se);
      if (pending) unsettled.set(base, pending);
      else unsettled.delete(base);
      setStatus(st);
      setSettings(se);
      setUnconfirmed(!!pending);
      setError('');
      return !pending || !!written && !remainingIntent(mergeIntent(null, written, false), st, se);
    } catch (e) {
      if (id === generation.current && !quiet) setError(e?.message || '读取录像状态失败');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }, [base]);

  useEffect(() => {
    mounted.current = true;
    reload();
    const timer = setInterval(() => {
      if (!writing.current && document.visibilityState === 'visible') reload(true);
    }, 15000);
    return () => {
      mounted.current = false;
      ++generation.current;
      clearInterval(timer);
    };
  }, [reload]);

  const draftBlocksStart = !settings?.enabled && blocksRecordingStart(plans, settings?.cameras, status?.cameras);
  const apply = useCallback(async (patch) => {
    if (!mounted.current || writing.current || busy || pendingWrites.has(base)) return false;
    const blocked = unconfirmed || unsettled.has(base);
    if (patch.enabled && (blocked || draftBlocksStart)) return false;
    if (Object.entries(patch.cameras || {}).some(([name, c]) =>
      c.enabled && (blocked || plans[name]))) return false;
    writing.current = true;
    ++generation.current;
    setBusy(true);
    let body = patch;
    let dispatched = false;
    try {
      body = recordingPatch(patch, state?.meta, status?.audio_supported === true || !!status?.timezone);
      dispatched = true;
      const remember = unknown => unsettled.set(base, mergeIntent(unsettled.get(base), body, unknown));
      const request = saveRecordingSettings({ base }, body).then(() => remember(false), e => {
        // The gateway validates an explicit directory before saving any fields.
        if (!rejectsWrite(e, body)) remember(true);
        throw e;
      });
      pendingWrites.set(base, request);
      try {
        await request;
      } finally {
        pendingWrites.delete(base);
      }
      // A saved plan settles its draft even if the panel unmounted mid-request;
      // only the plan fields are settled here, never an unrelated camera edit.
      const stored = dropSavedDrafts(drafts.get(base), body.cameras);
      if (stored !== drafts.get(base)) {
        if (Object.values(stored).some(Boolean)) drafts.set(base, stored);
        else drafts.delete(base);
      }
      if (mounted.current) setPlans(prev => dropSavedDrafts(prev, body.cameras));
      if (!mounted.current) return false;
      // A successful PUT confirms the switches, not the runtime state.
      if (settings && 'enabled' in body) setSettings(prev => ({ ...prev, enabled: body.enabled }));
      if (status && body.cameras) {
        setStatus(prev => ({ ...prev, cameras: prev.cameras.map(c =>
          typeof body.cameras[c.name]?.enabled === 'boolean'
            ? { ...c, enabled: body.cameras[c.name].enabled } : c) }));
      }
      const confirmed = await reload(true, body);
      if (!mounted.current) return false;
      setUnconfirmed(unsettled.has(base));
      if (confirmed) toast(unsettled.has(base) ? '本次修改已确认，其他设置仍待核实' : '已保存');
      return confirmed;
    } catch (e) {
      if (mounted.current) {
        setUnconfirmed(unsettled.has(base));
        // Unsupported local edits never reach the gateway; report their real reason.
        toast(!dispatched ? (e?.message || '设置无效') : rejectsWrite(e, body) ? e.message : '设置结果尚未确认', true);
      }
      return false;
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [base, busy, draftBlocksStart, plans, reload, settings, state?.meta, status, toast, unconfirmed]);

  const pickDesktopDir = useCallback(async () => {
    const api = window.imiDesktopRecording;
    if (!api?.pickDir) return;
    try {
      const dir = await api.pickDir();
      if (dir) await apply({ dir });
    } catch (e) {
      toast(e?.message || '选择文件夹失败', true);
    }
  }, [apply, toast]);

  const intent = unsettled.get(base);
  // Emergency stop controls: keep them available while anything may be recording
  // or a switch/plan change could start recording; hide them when everything is
  // off and only inert fields (retention, capacity...) are unconfirmed.
  const recordingActive = !!(settings?.enabled || status?.enabled || status?.cameras?.some(c => c.enabled));
  const stopCameras = Object.entries(intent?.cameras || {})
    .filter(([, c]) => c && (recordingActive || 'enabled' in c || c.mode)).map(([name]) => name);
  const canStopMaster = !!intent && (recordingActive || 'enabled' in intent || stopCameras.length > 0);
  const stopControls = unconfirmed && intent && <>
    {canStopMaster && <Button size="sm" isDisabled={busy}
      onPress={() => apply({ enabled: false })}>明确关闭总开关</Button>}
    {stopCameras.map(name => <Button key={name} size="sm" isDisabled={busy}
      onPress={() => apply({ cameras: { [name]: { enabled: false } } })}>
      明确关闭 {state?.meta?.[name]?.name || name}
    </Button>)}
  </>;
  if (error && !status) {
    return (
      <div className="rec-panel">
        <p className="rec-error">{error}</p>
        {stopControls}
        <Button size="sm" variant="outline" isDisabled={busy} onPress={() => reload()}>{unconfirmed ? '重试读取' : '重试'}</Button>
      </div>
    );
  }
  if (!status || !settings) {
    return <div className="rec-panel"><p className="set-hint">正在读取录像状态…</p></div>;
  }

  const s = settings;
  const dirs = status.dirs || s.candidates || [];
  const currentDir = status.dir || s.effective_dir || '';
  const noDir = !support.desktop && dirs.length === 0;
  const enabledCameras = (status.cameras || []).filter((c) => c.enabled).length;
  const capGb = Math.round((Number(s.max_bytes) || 0) / GIB);
  const capValue = CAP_OPTIONS.some(([v]) => v === capGb) ? capGb : null;

  return (
    <div className="rec-panel" data-testid="recording-panel">
      <section className="set-sec">
        <label className="set-label">状态</label>
        <div className="rec-status">
          <b className={!unconfirmed && status.enabled && status.dir_writable && !status.disk_low ? 'rec-ok' : ''}>
            {unconfirmed && (intent?.enabled !== undefined || s.enabled) ? '录像状态待确认' : recordingStateText(status)}
          </b>
          {error && <span className="rec-error">{error}</span>}
          {unconfirmed && <div role="status" className="rec-error">
            {intent?.unknown ? '设置结果尚未确认，可能已生效。' : '设置已写入，状态尚未确认。'}请重新读取或更正后保存：
            {['dir', 'retention_days', 'max_bytes', 'segment_secs', 'enabled'].filter(k => k in (intent || {})).map(k =>
              ({ dir: '目录', retention_days: '保留时间', max_bytes: '容量', segment_secs: '分片', enabled: '总开关' })[k]).join('、')}
            {Object.entries(intent?.cameras || {}).map(([name, c]) => <span key={name}>
              {state?.meta?.[name]?.name || name}：{['enabled' in c && '录像', 'audio' in c && '录音', c.mode && '计划'].filter(Boolean).join('、')}
            </span>)}
            {stopControls}
            <Button size="sm" variant="outline" isDisabled={busy} onPress={() => reload()}>重试读取</Button>
          </div>}
          {status.ffmpeg_version && <span className="rec-meta">{status.ffmpeg_version}</span>}
          {status.ffmpeg_error && <span className="rec-error">{status.ffmpeg_error}</span>}
          <span className="rec-meta">
            已用 {formatBytes(status.usage_bytes)} · 剩余 {formatBytes(status.free_bytes)}
            {status.total_bytes ? ` / 共 ${formatBytes(status.total_bytes)}` : ''}
          </span>
          {status.dir_error && <span className="rec-error">{status.dir_error}</span>}
        </div>
      </section>

      <section className="set-sec">
        <div className="settings-row">
          <span>启用连续录像</span>
          <Toggle label="启用连续录像" checked={s.enabled} disabled={busy || noDir || draftBlocksStart || (!s.enabled && unconfirmed)}
            onChange={(v) => apply({ enabled: !!v })} />
        </div>
        {noDir && s.enabled && (
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => apply({ enabled: false })}>
            关闭连续录像
          </Button>
        )}
        {draftBlocksStart && <p role="status" className="rec-error">请先保存或取消已启用摄像头的录像计划修改。</p>}
        <p className="set-hint">
          {noDir
            ? '还没有可用的共享文件夹，请先在飞牛应用中心为 IMI-LAN 授权共享文件夹（见下方「保存位置」）。'
            : '总开关关闭时，所有摄像头暂停录像，计划保留。'}
        </p>
      </section>

      <section className="set-sec">
        <label className="set-label">保存位置</label>
        {support.desktop ? (
          <div className="rec-dir-desktop">
            <span className="rec-meta rec-dir-path">{currentDir || '未设置'}</span>
            {window.imiDesktopRecording?.pickDir && (
              <Button size="sm" variant="outline" isDisabled={busy} onPress={pickDesktopDir}>选择文件夹…</Button>
            )}
          </div>
        ) : dirs.length === 0 ? (
          <div className="rec-dir-guide" data-testid="rec-dir-guide">
            <b>还没有可用的共享文件夹</b>
            <p>录像不再写入应用数据盘（那里在「文件管理」里看不到，也不好删除）。请先授权一个共享文件夹：</p>
            <ol>
              <li>打开飞牛「应用中心」→ IMI-LAN → 应用设置 / 文件夹授权；</li>
              <li>勾选一个已有共享文件夹，或新建一个（例如「监控录像」）；</li>
              <li>停止并重新启动 IMI-LAN，再回到这里选择该目录。</li>
            </ol>
          </div>
        ) : (
          <div className="rec-dirs" role="group" aria-label="保存位置">
            {dirs.map((d) => (
              <button key={d.path} type="button" disabled={busy}
                className={`rec-dir-btn${currentDir === d.path ? ' on' : ''}`}
                onClick={() => apply({ dir: d.path })}>
                <b>{d.label}</b>
                <span>{lastSeg(d.path)}</span>
              </button>
            ))}
          </div>
        )}
        <p className="set-hint">
          {support.desktop
            ? '录像仅在应用运行时进行；默认保存在系统「视频/影片」目录下的 IMI-LAN 文件夹。'
            : '录像只保存到已授权的共享文件夹，可在飞牛「文件管理」中直接查看与删除；不再提供应用数据目录。如需更换位置，请在飞牛应用中心授权更多共享文件夹后重启应用。'}
        </p>
      </section>

      <section className="set-sec">
        <div className="settings-row">
          <span>分片时长</span>
          <Seg label="分片时长" disabled={busy} value={s.segment_secs} options={SEG_OPTIONS}
            onChange={(v) => apply({ segment_secs: v })} />
        </div>
        <div className="settings-row">
          <span>保留时间</span>
          <Seg label="保留时间" disabled={busy} value={s.retention_days} options={RET_OPTIONS}
            onChange={(v) => apply({ retention_days: v })} />
        </div>
        <div className="settings-row">
          <span>容量上限</span>
          <Seg label="容量上限" disabled={busy} value={capValue ?? -1} options={CAP_OPTIONS}
            onChange={(v) => apply({ max_bytes: v * GIB })} />
        </div>
        <p className="set-hint">
          超过保留时间或容量上限的最旧分片会被自动清理（正在写入的分片不删）；磁盘剩余空间低于 1 GB 时会自动暂停录像。
        </p>
      </section>

      <section className="set-sec">
        <label className="set-label">摄像头（{enabledCameras}/{status.cameras?.length || 0} 路已启用）</label>
        {(!status.cameras || status.cameras.length === 0) ? (
          <p className="set-hint">还没有检测到可录制的摄像头流。</p>
        ) : (
          <div className="rec-cameras">
            {status.timezone && <span className="rec-meta">NAS 时区 · {status.timezone}</span>}
            {status.cameras.map((c) => {
              const cfg = s.cameras?.[c.name] || {};
              const title = state?.meta?.[c.name]?.name || c.label || c.name;
              const save = (patch) => apply({ cameras: { [c.name]: patch } });
              const audio = { recording: '正常录音', video_only: '仅视频降级', pending: '音轨待确认', off: '录音关闭', idle: '未录制' };
              const audioText = cfg.audio ? (audio[c.audio_state] || audio.pending) : audio.off;
              const actual = { recording: '录制中', scheduled: '等待时段', backoff: '重连中', error: '录像异常',
                idle: '等待视频流', disabled: c.enabled ? '总开关已关' : '未启用' }[c.state] || '等待中';
              return (
                <details className="rec-camera" key={c.name}>
                  <summary>
                    <div className="rec-cam-info">
                      <b>{title}</b>
                      <span className="rec-meta">{cfg.mode === 'scheduled' ? '定时' : '全天'} · {audioText}
                        {c.next_change && ` · ${c.next_change.slice(5, 16).replace('T', ' ')} ${c.in_schedule ? '停录' : '开录'}`}
                      </span>
                    </div>
                    <span className={!unconfirmed && c.state === 'recording' ? 'rec-ok' : 'rec-meta'}>
                      {intent?.cameras[c.name]?.enabled !== undefined ? '待确认' : actual}
                    </span>
                  </summary>
                  <div className="rec-body">
                    <div className="settings-row">
                      <span>启用录像</span>
                      <Toggle label={`录制 ${title}`} checked={c.enabled} disabled={busy || (!c.enabled && (unconfirmed || !!plans[c.name]))}
                        onChange={(v) => save({ enabled: !!v, label: title })} />
                    </div>
                    {c.last_error && <span className="rec-error">{c.last_error}</span>}
                    {status.audio_supported && <>
                      <div className="settings-row">
                        <span>录制声音</span>
                        <Toggle label="录制声音" checked={cfg.audio} disabled={busy}
                          onChange={(v) => save({ audio: !!v })} />
                      </div>
                      {c.audio_warning && <span className="rec-error">{c.audio_warning}</span>}
                    </>}
                    {status.timezone && <RecordingSchedule setting={cfg} busy={busy} save={save}
                      draft={plans[c.name]} setDraft={(value) => setPlans((prev) => ({ ...prev, [c.name]: value }))} />}
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>

      <div className="settings-actions">
        <Button size="sm" variant="outline" onPress={onOpenFiles}>查看录像文件</Button>
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => reload()}>刷新状态</Button>
      </div>
    </div>
  );
}
