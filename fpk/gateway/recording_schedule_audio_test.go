package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
	_ "time/tzdata"
)

func TestScheduleClockTransitions(t *testing.T) {
	daily := []int{1, 2, 3, 4, 5, 6, 7}
	plan, e := (cameraSetting{Mode: "scheduled", Periods: []recordingPeriod{{daily, "08:00", "22:00"}}}).compilePlan()
	if e != nil {
		t.Fatal(e)
	}
	for _, hour := range []int{8, 22} {
		at := time.Date(2026, 1, 5, hour, 0, 0, 0, time.UTC)
		if plan.allows(at) != (hour == 8) || plan.allows(at.Add(-time.Second)) == (hour == 8) {
			t.Fatal(at)
		}
	}
	night, e := (cameraSetting{Mode: "scheduled", Periods: []recordingPeriod{{daily, "22:00", "08:00"}}}).compilePlan()
	if e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 7*dayMinutes; i++ {
		at := time.Date(2026, 1, 5, 0, i, 0, 0, time.UTC)
		if night.allows(at) == plan.allows(at) {
			t.Fatal(at)
		}
	}
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	c := cameraSetting{Mode: "scheduled", Periods: []recordingPeriod{{[]int{7}, "01:30", "03:30"}, {[]int{1, 2, 3, 4, 5}, "22:00", "08:00"}}}
	p, err := c.compilePlan()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range [][2]string{
		{"2026-03-08T01:31:00-05:00", "2026-03-08T03:30:00-04:00"},
		{"2026-11-01T01:31:00-04:00", "2026-11-01T01:00:00-05:00"},
		{"2026-11-01T01:00:00-05:00", "2026-11-01T01:30:00-05:00"},
		{"2026-01-09T23:59:59-05:00", "2026-01-10T08:00:00-05:00"},
	} {
		now, err := time.Parse(time.RFC3339, row[0])
		if err != nil || p.next(now.In(zone)) != row[1] {
			t.Fatal(row)
		}
	}
	c.Periods = nil
	for i := 0; i < 33; i++ {
		at := time.Date(2026, 1, 5, 0, 2*i, 0, 0, time.UTC)
		c.Periods = append(c.Periods, recordingPeriod{daily, at.Format("15:04"), at.Add(time.Minute).Format("15:04")})
		if i == 31 {
			if _, err := c.compilePlan(); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := c.compilePlan(); err == nil {
		t.Fatal("too many periods")
	}
}

func TestScheduledAudioBoundary(t *testing.T) {
	for _, kind := range []string{"pending", "fallback", "active"} {
		t.Run(kind, func(t *testing.T) {
			now := time.Date(2026, 1, 5, 12, 0, 0, 0, time.UTC)
			c := newFakeController(map[string]string{"cam_a": "x"})
			s := enabledSettings("cam_a")
			setting := func(end string) cameraSetting {
				return cameraSetting{Enabled: true, Audio: true, Mode: "scheduled", Periods: []recordingPeriod{{[]int{1}, "08:00", end}}}
			}
			s.Cameras["cam_a"] = setting("22:00")
			var probes atomic.Int32
			started := make(chan struct{}, 3)
			done := make(chan struct{}, 3)
			m := newRecordingManager(recorderDeps{now: func() time.Time { return now }, ffmpegPath: "ffmpeg", startProc: c.start, listStreams: c.list, logf: t.Logf, streamEvery: time.Hour,
				inspectAudio: func(ctx context.Context, _, _ string) (string, string) {
					probes.Add(1)
					started <- struct{}{}
					if kind == "pending" {
						<-ctx.Done()
						done <- struct{}{}
					}
					if kind == "fallback" {
						return "", "missing"
					}
					return "aac", ""
				}}, s, []dirCandidate{{Path: t.TempDir()}}, false, "")
			defer m.close()
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("no probe")
			}
			want := 0
			if kind != "pending" {
				want = 1
				waitStartCount(t, c, 1)
				s.Cameras = map[string]cameraSetting{"cam_a": setting("20:00")}
				m.apply(s)
			}
			m.call(func() { now = now.Add(11 * time.Hour); m.reconcileSchedulesLocked() })
			if kind == "pending" {
				select {
				case <-done:
				case <-time.After(time.Second):
					t.Fatal("not cancelled")
				}
			}
			waitCam(t, m, "cam_a", func(cs cameraStatus) bool { return cs.State == "scheduled" && cs.AudioState == "idle" })
			m.call(func() { now = now.Add(10 * time.Minute); m.reconcileSchedulesLocked() })
			if probes.Load() != 1 || c.startCount() != want {
				t.Fatal(probes.Load(), c.startCount())
			}
		})
	}
}
