package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

func paServer(t *testing.T) *httptest.Server {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/auth/session" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"mode":"session","authenticated":false,"bootstrap_available":true}`))
	}))
	t.Cleanup(s.Close)
	return s
}

func errCode(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestValidateRemoteOrigin(t *testing.T) {
	ok := map[string]string{
		"https://pa.example.com":        "https://pa.example.com",
		" https://PA.example.com:8443/": "https://pa.example.com:8443",
		"http://127.0.0.1:4319":         "http://127.0.0.1:4319",
		"http://localhost:1":            "http://localhost:1",
	}
	for in, want := range ok {
		if got, err := validateRemoteOrigin(in); err != nil || got != want {
			t.Fatalf("%q => %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "pa.example.com", "http://pa.example.com", "ftp://x.com", "https://u:p@x.com", "https://x.com/path", "https://x.com/?a=1", "https://x.com/#f", "https://x.com?", "https://"} {
		if _, err := validateRemoteOrigin(bad); errCode(err) != errInvalidOrigin {
			t.Fatalf("%q accepted: %v", bad, err)
		}
	}
}

func TestServerChoicePersistsAndSwitchesProxy(t *testing.T) {
	dir := t.TempDir()
	upstream := paServer(t)
	h := newAppHandler(fstest.MapFS{"index.html": {Data: []byte("x")}}, "http://127.0.0.1:1")
	s := newServerState(dir, desktopConfig{apiOrigin: "http://127.0.0.1:1"}, nil, h.setAPIOrigin)
	if s.get().Configured {
		t.Fatal("fresh state is configured")
	}
	got, err := s.set(context.Background(), serverModeRemote, upstream.URL)
	if err != nil || !got.Configured || got.Mode != serverModeRemote || got.Origin != upstream.URL {
		t.Fatalf("%+v %v", got, err)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/v1/auth/session", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("proxy not switched: %d", w.Code)
	}
	// round trip through a fresh state
	again := newServerState(dir, desktopConfig{apiOrigin: "http://127.0.0.1:1"}, nil, nil).get()
	if !again.Configured || again.Mode != serverModeRemote || again.Origin != upstream.URL {
		t.Fatalf("%+v", again)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "server.json"))
	if string(raw) != `{"mode":"remote","origin":"`+upstream.URL+`"}` {
		t.Fatalf("file: %s", raw)
	}
	// local mode uses the managed daemon origin and drops the remote origin from disk
	s2 := newServerState(dir, desktopConfig{apiOrigin: "http://127.0.0.1:4319"}, func() string { return "http://127.0.0.1:5555" }, h.setAPIOrigin)
	got, err = s2.set(context.Background(), serverModeLocal, "")
	if err != nil || got.Mode != serverModeLocal || got.Origin != "http://127.0.0.1:5555" {
		t.Fatalf("%+v %v", got, err)
	}
	raw, _ = os.ReadFile(filepath.Join(dir, "server.json"))
	if string(raw) != `{"mode":"local"}` {
		t.Fatalf("file: %s", raw)
	}
}

func TestServerChoiceEnvLocks(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "server.json"), []byte(`{"mode":"remote","origin":"https://saved.example.com"}`), 0o600)
	c, err := resolveConfig(func(k string) string {
		if k == "PA_API_ORIGIN" {
			return "http://127.0.0.1:9000"
		}
		return ""
	}, false)
	if err != nil || !c.apiLocked {
		t.Fatalf("%+v %v", c, err)
	}
	s := newServerState(dir, c, nil, nil)
	if g := s.get(); !g.Locked || !g.Configured || g.Origin != "http://127.0.0.1:9000" {
		t.Fatalf("%+v", g)
	}
	if _, err := s.set(context.Background(), serverModeLocal, ""); errCode(err) != errServerChoiceLocked {
		t.Fatalf("%v", err)
	}
}

func TestServerChoiceProbeFailures(t *testing.T) {
	s := newServerState(t.TempDir(), desktopConfig{apiOrigin: "http://127.0.0.1:1"}, nil, nil)
	ctx := context.Background()
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	notPA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("<html>hi</html>")) }))
	defer notPA.Close()
	notFound := httptest.NewServer(http.NotFoundHandler())
	defer notFound.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, notPA.URL, http.StatusFound) }))
	defer redirect.Close()
	cases := []struct{ name, origin, want string }{
		{"bad scheme", "http://pa.example.com", errInvalidOrigin},
		{"unreachable", deadURL, errUnreachable},
		{"html", notPA.URL, errNotPersonalAssist},
		{"404", notFound.URL, errNotPersonalAssist},
		{"redirect refused", redirect.URL, errNotPersonalAssist},
	}
	for _, c := range cases {
		if _, err := s.set(ctx, serverModeRemote, c.origin); errCode(err) != c.want {
			t.Fatalf("%s: %v", c.name, err)
		}
	}
	if _, err := s.set(ctx, "weird", ""); errCode(err) != errInvalidOrigin {
		t.Fatal(err)
	}
	if s.get().Configured {
		t.Fatal("failed probe must not persist")
	}
	if _, err := os.Stat(s.path); !os.IsNotExist(err) {
		t.Fatal("server.json written on failure")
	}
}

func TestServerChoiceBindingsAreGated(t *testing.T) {
	n := &NativeAssistant{allowed: func(context.Context) bool { return false }, server: newServerState(t.TempDir(), desktopConfig{}, nil, nil)}
	if _, err := n.GetServerChoice(context.Background()); errCode(err) != errForbiddenCall {
		t.Fatal(err)
	}
	if _, err := n.SetServerChoice(context.Background(), serverModeLocal, ""); errCode(err) != errForbiddenCall {
		t.Fatal(err)
	}
	n.allowed = nil
	if g, err := n.GetServerChoice(context.Background()); err != nil || g.Configured {
		t.Fatalf("%+v %v", g, err)
	}
}
