package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestCSPAndSPAFallback(t *testing.T) {
	h := newAppHandler(fstest.MapFS{"index.html": {Data: []byte("<html>ok</html>")}, "assets/app.js": {Data: []byte("ok")}}, "http://127.0.0.1:1")
	for _, path := range []string{"mygo://localhost/", "mygo://localhost/projects/1"} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'self'") {
			t.Fatalf("%s: status=%d csp=%q", path, w.Code, w.Header().Get("Content-Security-Policy"))
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "mygo://other/", nil))
	if w.Code != http.StatusNotFound {
		t.Fatal(w.Code)
	}
}

func TestAllowedOriginGuard(t *testing.T) {
	if !allowedOrigin("mygo://localhost/", "") || allowedOrigin("https://evil.example/", "") || !allowedOrigin("http://127.0.0.1:4188/x", "http://127.0.0.1:4188") {
		t.Fatal("origin guard failed")
	}
}

func TestNativeAssistantLockInvariants(t *testing.T) {
	n := &NativeAssistant{capture: func() ([]byte, error) { return []byte("png"), nil }, registry: newLocalRegistry()}
	if err := n.SetGlobalHotkey("CmdOrCtrl+Shift+P"); err != nil {
		t.Fatal(err)
	}
	if !n.ToggleSpotlightOverlay() {
		t.Fatal("spotlight did not open")
	}
	if _, err := n.CaptureScreenRegion(); err != nil {
		t.Fatal(err)
	}
	n.OnSystemLockChanged(true)
	if n.ToggleSpotlightOverlay() {
		t.Fatal("spotlight opened while locked")
	}
	if _, err := n.CaptureScreenRegion(); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatal("capture was not fail-closed")
	}
	if got := n.UpdateTraySummary(5, 2, true); !strings.Contains(got, "Locked") || strings.Contains(got, "5") {
		t.Fatal("tray leaked sensitive summary")
	}
	if n.registry.isLocked() == false {
		t.Fatal("registry lock was not propagated")
	}
}
