package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestCapsuleWindowOptions(t *testing.T) {
	o := capsuleWindowOptions()
	if o.Width != 360 || o.Height != 64 || !o.AlwaysOnTop || !o.Frameless || !o.Hidden || !o.DisableResize || !o.SkipTaskbar {
		t.Fatalf("unexpected capsule window options: %+v", o)
	}
	if !allowedOrigin(o.URL, "") || !strings.HasSuffix(o.URL, "/capsule.html") {
		t.Fatalf("capsule url %q not on the app origin", o.URL)
	}
}

func TestCapsuleHotkeyAndAlwaysEnv(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	if got := capsuleHotkey(env(nil)); got != defaultCapsuleKey {
		t.Fatal(got)
	}
	if got := capsuleHotkey(env(map[string]string{capsuleHotkeyEnvVar: "Alt+Space"})); got != "Alt+Space" {
		t.Fatal(got)
	}
	if got := capsuleHotkey(env(map[string]string{capsuleHotkeyEnvVar: "rm -rf"})); got != defaultCapsuleKey {
		t.Fatal("invalid accelerator accepted")
	}
	if !capsuleAlwaysShown(env(map[string]string{capsuleAlwaysOnEnv: "1"})) || capsuleAlwaysShown(env(nil)) {
		t.Fatal("always flag wrong")
	}
}

func TestCapsuleToggleSpecAndTrust(t *testing.T) {
	var shown []bool
	trusted := true
	n := &NativeAssistant{registry: newLocalRegistry(), capsuleKey: defaultCapsuleKey, allowed: func(context.Context) bool { return trusted }, showCapsule: func(v bool) { shown = append(shown, v) }}
	if v, err := n.ToggleCapsule(context.Background()); err != nil || !v {
		t.Fatal(v, err)
	}
	spec, _ := n.GetCapsuleSpec(context.Background())
	if !spec.Visible || spec.Locked || spec.Width != 360 || spec.Height != 64 {
		t.Fatalf("%+v", spec)
	}
	n.OnSystemLockChanged(true)
	spec, _ = n.GetCapsuleSpec(context.Background())
	if !spec.Locked || !spec.Visible {
		t.Fatalf("locked capsule must stay visible but redacted: %+v", spec)
	}
	trusted = false
	if _, err := n.ToggleCapsule(context.Background()); err == nil {
		t.Fatal("untrusted toggle allowed")
	}
	if _, err := n.GetCapsuleSpec(context.Background()); err == nil {
		t.Fatal("untrusted spec allowed")
	}
	if len(shown) != 1 || !shown[0] {
		t.Fatalf("shown=%v", shown)
	}
}

func TestOpenMainWindowHandoff(t *testing.T) {
	opened := 0
	n := &NativeAssistant{openMain: func() { opened++ }}
	if ok, err := n.OpenMainWindow(context.Background()); err != nil || !ok || opened != 1 {
		t.Fatal(ok, err, opened)
	}
	if _, err := (&NativeAssistant{}).OpenMainWindow(context.Background()); err == nil {
		t.Fatal("missing opener must error")
	}
}

func TestCaptureServedOnlyWhileUnlockedAnd423AfterLock(t *testing.T) {
	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 16)...)
	n := &NativeAssistant{registry: reg, bridge: b, capture: func() ([]byte, error) { return png, nil }}
	res, err := n.CaptureScreenRegion()
	if err != nil || !strings.HasPrefix(res.Ref, "pa-local://capture/") || res.LoopbackURL == "" {
		t.Fatal(res, err)
	}
	id := strings.TrimPrefix(res.Ref, "pa-local://capture/")
	get := func(token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, b.origin+"/capture/"+id, nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		return w
	}
	if w := get("bad"); w.Code != http.StatusForbidden {
		t.Fatal(w.Code)
	}
	if w := get(b.token); w.Code != http.StatusOK || w.Header().Get("Content-Type") != "image/png" {
		t.Fatal(w.Code, w.Header().Get("Content-Type"))
	}
	n.OnSystemLockChanged(true)
	if w := get(b.token); w.Code != http.StatusLocked {
		t.Fatalf("locked capture read = %d", w.Code)
	}
	if _, err := n.CaptureScreenRegion(); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatal("capture not 423 while locked")
	}
	n.OnSystemLockChanged(false)
	if w := get(b.token); w.Code != http.StatusNotFound {
		t.Fatalf("captures must be purged on lock, got %d", w.Code)
	}
}

func TestCaptureEvictionAndBounds(t *testing.T) {
	reg := newLocalRegistry()
	first, _ := reg.putCapture([]byte("a"))
	for i := 0; i < maxCaptures; i++ {
		if _, err := reg.putCapture([]byte("b")); err != nil {
			t.Fatal(err)
		}
	}
	if _, ok := reg.getCapture(first); ok {
		t.Fatal("oldest capture not evicted")
	}
	if _, err := reg.putCapture(nil); err == nil {
		t.Fatal("empty capture accepted")
	}
}

func TestHTMLPagesGetCSPAndMime(t *testing.T) {
	h := newAppHandler(fstest.MapFS{"index.html": {Data: []byte("<html>i</html>")}, "capsule.html": {Data: []byte("<html>c</html>")}, "capsule.js": {Data: []byte("x")}, "capsule-core.mjs": {Data: []byte("x")}}, "http://127.0.0.1:1")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "mygo://localhost/capsule.html", nil))
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") || !strings.Contains(w.Header().Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatalf("%d %v", w.Code, w.Header())
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "mygo://localhost/capsule.js", nil))
	if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
		t.Fatal(w.Header().Get("Content-Type"))
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "mygo://localhost/capsule-core.mjs", nil))
	if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
		t.Fatal("module script needs a JS mime type")
	}
}

func TestCapsuleApprovalBadgeAndLockRedaction(t *testing.T) {
	trusted := true
	n := &NativeAssistant{
		registry:   newLocalRegistry(),
		capsuleKey: defaultCapsuleKey,
		allowed:    func(context.Context) bool { return trusted },
	}
	badge, err := n.UpdateCapsuleApprovalState(context.Background(), 2, 1, "hard_stop", "清理 4.2GB 构建缓存", false)
	if err != nil {
		t.Fatalf("UpdateCapsuleApprovalState failed: %v", err)
	}
	if badge.PendingCount != 3 || badge.StewardCount != 2 || badge.HardStopCount != 1 || badge.UrgentKind != "hard_stop" || badge.UrgentTitle != "清理 4.2GB 构建缓存" {
		t.Fatalf("unexpected badge: %+v", badge)
	}
	if !strings.Contains(badge.Label, "Hard-Stop") {
		t.Fatalf("expected Hard-Stop label, got %q", badge.Label)
	}

	spec, err := n.GetCapsuleSpec(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if spec.ApprovalBadge.PendingCount != 3 || spec.ApprovalBadge.StewardCount != 2 || spec.ApprovalBadge.HardStopCount != 1 {
		t.Fatalf("spec badge mismatch: %+v", spec.ApprovalBadge)
	}

	// Reconcile state takes precedence in label.
	recBadge, err := n.UpdateCapsuleApprovalState(context.Background(), 1, 0, "", "提案执行中断", true)
	if err != nil || !recBadge.ReconcileRequired || recBadge.Label != "待对账" || recBadge.UrgentKind != "reconcile" {
		t.Fatalf("unexpected reconcile badge: %+v err=%v", recBadge, err)
	}

	// Lock screen redacts badge and never leaks counts or titles.
	n.OnSystemLockChanged(true)
	lockedSpec, err := n.GetCapsuleSpec(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if lockedSpec.ApprovalBadge.PendingCount != 0 || lockedSpec.ApprovalBadge.UrgentTitle != "" || !strings.Contains(lockedSpec.ApprovalBadge.Label, "锁屏") {
		t.Fatalf("locked spec leaked approval state: %+v", lockedSpec.ApprovalBadge)
	}
	lockedUpdate, err := n.UpdateCapsuleApprovalState(context.Background(), 3, 2, "steward", "机密提案", false)
	if err != nil || lockedUpdate.PendingCount != 0 || lockedUpdate.UrgentTitle != "" {
		t.Fatalf("locked update leaked approval state: %+v err=%v", lockedUpdate, err)
	}

	// Untrusted caller rejected.
	trusted = false
	if _, err := n.UpdateCapsuleApprovalState(context.Background(), 1, 0, "steward", "x", false); err == nil {
		t.Fatal("untrusted UpdateCapsuleApprovalState allowed")
	}
}

func TestCapsuleQuickDispatchHandoff(t *testing.T) {
	opened := 0
	var handed []CapsuleDispatchHandoff
	trusted := true
	n := &NativeAssistant{
		registry:          newLocalRegistry(),
		capsuleKey:        defaultCapsuleKey,
		allowed:           func(context.Context) bool { return trusted },
		openMain:          func() { opened++ },
		onDispatchHandoff: func(h CapsuleDispatchHandoff) { handed = append(handed, h) },
	}

	res, err := n.QuickDispatchHandoff(context.Background(), CapsuleDispatchHandoff{
		TargetRoute: "/assets?tab=steward",
		Reason:      "steward_proposal",
		ItemRef:     "prop_123",
		Prompt:      "审阅管家清理提案",
	})
	if err != nil {
		t.Fatalf("QuickDispatchHandoff failed: %v", err)
	}
	if opened != 1 || len(handed) != 1 || res.TargetRoute != "/assets?tab=steward" || res.ItemRef != "prop_123" {
		t.Fatalf("unexpected handoff result: opened=%d handed=%+v res=%+v", opened, handed, res)
	}

	spec, err := n.GetCapsuleSpec(context.Background())
	if err != nil || spec.PendingHandoff == nil || spec.PendingHandoff.ItemRef != "prop_123" {
		t.Fatalf("pending handoff missing in spec: %+v err=%v", spec, err)
	}

	consumed, err := n.ConsumeDispatchHandoff(context.Background())
	if err != nil || consumed == nil || consumed.ItemRef != "prop_123" {
		t.Fatalf("ConsumeDispatchHandoff failed: %+v err=%v", consumed, err)
	}
	second, err := n.ConsumeDispatchHandoff(context.Background())
	if err != nil || second != nil {
		t.Fatalf("expected cleared handoff on second consume, got %+v err=%v", second, err)
	}

	for _, route := range []string{"", "   "} {
		handoff, err := n.QuickDispatchHandoff(context.Background(), CapsuleDispatchHandoff{TargetRoute: route})
		if err != nil || handoff.TargetRoute != "/inbox" || handed[len(handed)-1].TargetRoute != "/inbox" {
			t.Fatalf("default handoff for %q = %+v, err=%v", route, handoff, err)
		}
	}

	// External or protocol-relative routes must be rejected.
	for _, badRoute := range []string{"https://evil.example/x", "//evil.example/x"} {
		if _, err := n.QuickDispatchHandoff(context.Background(), CapsuleDispatchHandoff{TargetRoute: badRoute}); err == nil {
			t.Fatalf("bad route %q accepted", badRoute)
		}
	}

	// Lock screen fails closed with 423.
	n.OnSystemLockChanged(true)
	if _, err := n.QuickDispatchHandoff(context.Background(), CapsuleDispatchHandoff{TargetRoute: "/inbox"}); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on QuickDispatchHandoff while locked, got %v", err)
	}
	if _, err := n.ConsumeDispatchHandoff(context.Background()); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on ConsumeDispatchHandoff while locked, got %v", err)
	}
}
