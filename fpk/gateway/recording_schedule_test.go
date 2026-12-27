package main

import (
	"strings"
	"testing"
	"time"
)

func TestWeeklyPlan(t *testing.T) {
	mon := time.Date(2026, 1, 5, 0, 0, 0, 0, time.Local)
	w := func(day int, s, e string) recordingPeriod { return recordingPeriod{[]int{day}, s, e} }
	plan := func(p ...recordingPeriod) (*weeklyPlan, error) {
		return (cameraSetting{Mode: "scheduled", Periods: p}).compilePlan()
	}
	p, e := plan(w(7, "22:00", "02:00"), w(1, "02:00", "03:00"), w(1, "08:00", "12:00"), w(1, "13:00", "17:00"))
	if e != nil {
		t.Fatal(e)
	}
	for h, want := range map[int]bool{-3: false, -2: true, 0: true, 2: true, 3: false, 8: true, 12: false, 13: true, 17: false, 32: false} {
		if p.allows(mon.Add(time.Duration(h)*time.Hour)) != want {
			t.Fatal(h)
		}
	}
	if p.next(mon) != mon.Add(3*time.Hour).Format(time.RFC3339) {
		t.Fatal("touching boundaries")
	}
	for _, bad := range [][]recordingPeriod{nil, {w(7, "22:00", "02:00"), w(1, "01:00", "04:00")}, {w(2, "00:00", "00:00")}, {w(0, "02:00", "03:00")}, {w(1, "24:00", "08:00")}, {{nil, "05:00", "10:00"}}} {
		if _, err := plan(bad...); err == nil {
			t.Fatal(bad)
		}
	}
	all, err := (cameraSetting{}).compilePlan()
	if err != nil || !all.allows(mon) || all.next(mon) != "" {
		t.Fatal("legacy")
	}
}

func TestScheduledBootReconnect(t *testing.T) {
	for _, hour := range []int{2, 10} {
		now := time.Date(2026, 1, 5, hour, 0, 0, 0, time.Local)
		c := newFakeController(map[string]string{"cam_a": "x"})
		s := enabledSettings("cam_a")
		conf := cameraSetting{Enabled: true, Mode: "scheduled", Periods: []recordingPeriod{{[]int{1}, "08:00", "22:00"}}}
		s.Cameras["cam_a"] = conf
		dir := t.TempDir()
		m := newRecordingManager(recorderDeps{now: func() time.Time { return now }, logf: t.Logf, ffmpegPath: "ffmpeg", listStreams: c.list, startProc: c.start, streamEvery: time.Hour}, s, []dirCandidate{{Path: dir}}, false, "")
		defer m.close()
		if c.startCount() != hour/10 {
			t.Fatal("boot", hour)
		}
		tick := func(h int) {
			m.call(func() { now = time.Date(2026, 1, 5, h, 0, 0, 0, time.Local); m.reconcileSchedulesLocked() })
		}
		tick(10)
		tick(10)
		if c.startCount() != 1 {
			t.Fatal("duplicate")
		}
		c.setStreams(nil)
		m.refreshStreams()
		waitCam(t, m, "cam_a", func(c cameraStatus) bool { return c.State == stateIdle })
		tick(22)
		c.setStreams(map[string]string{"cam_a": "y"})
		m.refreshStreams()
		if c.startCount() != 1 {
			t.Fatal("reconnect outside window")
		}
		tick(15)
		waitStartCount(t, c, 2)
		s.Enabled = false
		m.apply(s)
		waitCam(t, m, "cam_a", func(c cameraStatus) bool { return c.State == stateDisabled && c.Enabled })
		s.Enabled = true
		conf.Periods = []recordingPeriod{{[]int{1}, "16:00", "18:00"}}
		s.Cameras = map[string]cameraSetting{"cam_a": conf}
		m.apply(s)
		if c.startCount() != 2 {
			t.Fatal("edit")
		}
		tick(16)
		waitStartCount(t, c, 3)
		tick(18)
		waitCam(t, m, "cam_a", func(c cameraStatus) bool { return c.State == "scheduled" && c.Enabled })
	}
}

func TestPartialCameraPatch(t *testing.T) {
	s := enabledSettings("cam_a")
	s.Enabled = false
	_, _, cfg, _, mux := newTestRecordingService(t, newFakeController(nil), s)
	put := func(body string, code int) {
		r := doReq(mux, "PUT", "/recording/settings", body, nil)
		if r.Code != code {
			t.Fatal(r.Code, r.Body.String())
		}
	}
	put(`{"cameras":{"cam_a":{"label":"first","audio":true,"mode":"scheduled","periods":[{"days":[1,7],"start":"20:00","end":"04:00"}]},"cam_b":true}}`, 200)
	put(`{"cameras":{"cam_a":false}}`, 200)
	put(`{"cameras":{"cam_a":{"label":"renamed"}}}`, 200)
	put(`{"cameras":{"cam_a":{"enabled":true}}}`, 200)
	put(`{"cameras":{"cam_a":{"periods":[]}}}`, 400)
	saved, err := loadRecordingSettings(cfg)
	a, b := saved.Cameras["cam_a"], saved.Cameras["cam_b"]
	if err != nil || !a.Audio || !a.Enabled || a.Mode != "scheduled" || len(a.Periods) != 1 || a.Folder != "first" || a.Label != "renamed" || b.Audio || !b.Enabled || strings.Contains(b.Mode, "scheduled") {
		t.Fatal(saved, err)
	}
}

func TestBadStoredPlanFailsClosed(t *testing.T) {
	s := enabledSettings("cam_a")
	s.MaxBytes = 200 << 30
	s.Cameras["cam_b"] = cameraSetting{Enabled: true, Mode: "scheduled"}
	file := t.TempDir() + "/recording.json"
	if err := saveRecordingSettings(file, s); err != nil {
		t.Fatal(err)
	}
	got, err := loadRecordingSettings(file)
	if err != nil || got.Cameras["cam_b"].Enabled || !got.Cameras["cam_a"].Enabled || got.MaxBytes != s.MaxBytes {
		t.Fatal(got, err)
	}
}

func TestFirstPlanAtNight(t *testing.T) {
	s := enabledSettings("new_cam")
	s.Cameras["new_cam"] = cameraSetting{}
	c := newFakeController(map[string]string{"new_cam": "stream"})
	_, m, _, _, mux := newTestRecordingService(t, c, s)
	m.call(func() { m.deps.now = func() time.Time { return time.Date(2026, 1, 5, 23, 0, 0, 0, time.Local) } })
	for _, body := range []string{
		`{"cameras":{"new_cam":{"audio":true}}}`,
		`{"cameras":{"new_cam":{"mode":"scheduled","periods":[{"days":[1,2,3,4,5,6,7],"start":"08:00","end":"22:00"}]}}}`,
		`{"cameras":{"new_cam":true}}`,
	} {
		r := doReq(mux, "PUT", "/recording/settings", body, nil)
		if r.Code != 200 || c.startCount() != 0 {
			t.Fatal(r.Body.String(), c.startCount())
		}
	}
	waitCam(t, m, "new_cam", func(cs cameraStatus) bool { return cs.State == "scheduled" && cs.Enabled })
}
