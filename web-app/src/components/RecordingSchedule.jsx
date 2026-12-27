import React, { useEffect, useRef, useState } from 'react';
import { Button, Popover } from '@heroui/react';

const days = [...'一二三四五六日'];
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));
const pad2 = (n) => String(n).padStart(2, '0');
const splitClock = (value) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? [Number(m[1]), Number(m[2])] : [0, 0];
};
const initial = () => ({ start: '08:00', end: '18:00', days: [1, 2, 3, 4, 5, 6, 7] });

// Click-to-pick time control: HeroUI Popover + two scrollable hour/minute lists.
// "HH:MM" strings stay the wire/draft format.
function ClockField({ label, value, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const hourCol = useRef(null);
  const minuteCol = useRef(null);
  const [hour, minute] = splitClock(value);
  // Keep a saved non-5-minute value visible/selectable instead of silently rounding it.
  const minuteOptions = MINUTES.includes(pad2(minute)) ? MINUTES : [...MINUTES, pad2(minute)].sort();
  useEffect(() => {
    if (!open) return;
    hourCol.current?.querySelector('.on')?.scrollIntoView({ block: 'center' });
    minuteCol.current?.querySelector('.on')?.scrollIntoView({ block: 'center' });
  }, [open]);
  const pickHour = (h) => onChange(`${pad2(h)}:${pad2(minute)}`);
  const pickMinute = (m) => {
    onChange(`${pad2(hour)}:${pad2(m)}`);
    setOpen(false);
  };
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button size="sm" variant="outline" isDisabled={disabled} aria-label={label}
        className="rec-time-btn" data-value={value || ''}>
        <span>{value || '--:--'}</span>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
        </svg>
      </Button>
      <Popover.Content placement="bottom start" offset={6} className="rec-clock-pop">
        <Popover.Dialog className="rec-clock-dialog">
          <div className="rec-clock-cols">
            <div className="rec-clock-group">
              <span className="rec-clock-head">时</span>
              <div className="rec-clock-col" ref={hourCol} role="group" aria-label={`${label} 小时`}>
                {HOURS.map((h) => (
                  <button key={h} type="button" disabled={disabled} aria-pressed={Number(h) === hour}
                    className={Number(h) === hour ? 'on' : ''}
                    onClick={() => pickHour(Number(h))}>{h}</button>
                ))}
              </div>
            </div>
            <div className="rec-clock-group">
              <span className="rec-clock-head">分</span>
              <div className="rec-clock-col" ref={minuteCol} role="group" aria-label={`${label} 分钟`}>
                {minuteOptions.map((m) => (
                  <button key={m} type="button" disabled={disabled} aria-pressed={Number(m) === minute}
                    className={Number(m) === minute ? 'on' : ''}
                    onClick={() => pickMinute(Number(m))}>{m}</button>
                ))}
              </div>
            </div>
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

export default function RecordingSchedule({ setting, save, busy, draft, setDraft }) {
  // Keep unfinished edits across the panel's periodic settings refresh.
  const mode = draft?.mode ?? (setting.mode || 'all');
  const periods = draft?.periods ?? setting.periods ?? [];
  const scheduled = mode === 'scheduled';
  const edit = (rows) => setDraft({ mode, periods: rows });
  const update = (index, patch) => edit(periods.map((p, i) => i === index ? { ...p, ...patch } : p));
  const invalid = scheduled && (!periods.length || periods.some((p) =>
    !p.start || !p.end || p.start === p.end || !p.days.length));

  return (
    <fieldset className="rec-plan" disabled={busy}>
      <div className="seg" role="group" aria-label="录像模式">
        {['all', 'scheduled'].map((v) => (
          <button key={v} type="button" aria-pressed={mode === v} className={mode === v ? 'on' : ''}
            onClick={() => setDraft({ mode: v, periods: v === 'scheduled' && !periods.length ? [initial()] : periods })}>
            {v === 'all' ? '全天录像' : '定时录像'}
          </button>
        ))}
      </div>
      {scheduled && <>
        {periods.map((p, i) => (
          <div className="rec-period" key={i}>
            <div className="rec-clock">
              <ClockField label={`开始时间 ${i + 1}`} value={p.start} disabled={busy}
                onChange={(v) => update(i, { start: v })} />
              <span>{p.end && p.end < p.start ? '至次日' : '至'}</span>
              <ClockField label={`结束时间 ${i + 1}`} value={p.end} disabled={busy}
                onChange={(v) => update(i, { end: v })} />
              <button type="button" aria-label={`删除时段 ${i + 1}`} title="删除时段"
                onClick={() => edit(periods.filter((_, j) => j !== i))}>×</button>
            </div>
            <div className="rec-week" role="group" aria-label={`时段 ${i + 1} 开始日`}>
              {days.map((day, j) => {
                const n = j + 1;
                const on = p.days.includes(n);
                return <button type="button" key={day} aria-label={`星期${day}`} aria-pressed={on}
                  onClick={() => update(i, { days: on ? p.days.filter((d) => d !== n) : [...p.days, n].sort() })}>{day}</button>;
              })}
            </div>
          </div>
        ))}
        <span className="rec-meta">跨午夜的时段归开始日。</span>
        <Button size="sm" variant="outline" isDisabled={busy || periods.length >= 32}
          onPress={() => edit([...periods, initial()])}>+ 添加时段</Button>
        {invalid && <span className="rec-error">至少保留一个时段，每段需选择开始日，起止时间不能相同。</span>}
      </>}
      {draft && <div className="settings-actions">
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setDraft(null)}>取消</Button>
        <Button size="sm" isDisabled={busy || invalid} onPress={async () => {
          if (await save(scheduled ? draft : { mode: 'all' })) setDraft(null);
        }}>保存计划</Button>
      </div>}
    </fieldset>
  );
}
