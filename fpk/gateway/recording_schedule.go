package main

import (
	"fmt"
	"time"
)

// Days use ISO weekdays (Monday=1). A period belongs to its start day.
type recordingPeriod struct {
	Days  []int  `json:"days"`
	Start string `json:"start"`
	End   string `json:"end"`
}

const dayMinutes = 24 * 60

type weeklyPlan [7 * dayMinutes]bool

func clockMinute(s string) (int, error) {
	t, err := time.Parse("15:04", s)
	if err != nil || t.Format("15:04") != s {
		return 0, fmt.Errorf("时间须为 HH:MM")
	}
	return t.Hour()*60 + t.Minute(), nil
}

// nil means all day. Compiling once also merges touching periods, without
// an extra stop/start at their common boundary.
func (c cameraSetting) compilePlan() (*weeklyPlan, error) {
	if c.Mode != "" && c.Mode != "all" && c.Mode != "scheduled" {
		return nil, fmt.Errorf("未知录像模式")
	}
	if len(c.Periods) > 32 || c.Mode == "scheduled" && len(c.Periods) == 0 {
		return nil, fmt.Errorf("定时录像需设置 1 至 32 个时段")
	}
	if len(c.Periods) == 0 {
		return nil, nil
	}
	p := new(weeklyPlan)
	for _, w := range c.Periods {
		start, err := clockMinute(w.Start)
		if err != nil {
			return nil, err
		}
		end, err := clockMinute(w.End)
		if err != nil {
			return nil, err
		}
		if start == end {
			return nil, fmt.Errorf("开始与结束不能相同，全天录像请选择全天模式")
		}
		if end < start {
			end += dayMinutes
		}
		if len(w.Days) == 0 || len(w.Days) > 7 {
			return nil, fmt.Errorf("请为每段选择星期")
		}
		for _, d := range w.Days {
			if d < 1 || d > 7 {
				return nil, fmt.Errorf("星期须为 1 至 7")
			}
			for i := start; i < end; i++ {
				pos := ((d-1)*dayMinutes + i) % len(p)
				if p[pos] {
					return nil, fmt.Errorf("时段重叠，请检查跨日及星期设置")
				}
				p[pos] = true
			}
		}
	}
	if c.Mode != "scheduled" {
		return nil, nil
	}
	return p, nil
}

func (p *weeklyPlan) allows(t time.Time) bool {
	if p == nil {
		return true
	}
	d := (int(t.Weekday()) + 6) % 7
	return p[d*dayMinutes+t.Hour()*60+t.Minute()]
}

// Walk real minutes, including skipped/repeated local hours on DST changes.
func (p *weeklyPlan) next(t time.Time) string {
	if p == nil {
		return ""
	}
	current := p.allows(t)
	next := t.Truncate(time.Minute)
	for i := 0; i < 8*dayMinutes; i++ {
		next = next.Add(time.Minute)
		if current != p.allows(next) {
			return next.Format(time.RFC3339)
		}
	}
	return ""
}

func (m *recordingManager) reconcileSchedulesLocked() {
	for name := range m.plans {
		m.reconcileOneLocked(m.ensureCameraLocked(name))
	}
}
