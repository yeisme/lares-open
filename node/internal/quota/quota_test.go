package quota

import (
	"encoding/json"
	"lares/node/internal/proto"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestReadCodexLatestRateLimits(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".codex", "sessions", "2026", "11", "13")
	os.MkdirAll(dir, 0o755)
	lines := []string{
		`{"timestamp":"2026-11-13T01:00:00Z","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":10.0,"window_minutes":300,"resets_in_seconds":600},"secondary":null}}}`,
		`{"timestamp":"2026-11-13T02:00:00Z","payload":{"type":"token_count","email":"a@b.c","rate_limits":{"primary":{"used_percent":42.5,"window_minutes":300,"resets_at":1790000000},"secondary":{"used_percent":7,"window_minutes":10080,"resets_in_seconds":3600}}}}`,
		`{"payload":{"rate_limits":{"primary":null,"secondary":null}}}`,
	}
	os.WriteFile(filepath.Join(dir, "r.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600)
	accts := Read(home, "box")
	if len(accts) != 1 {
		t.Fatalf("accounts %+v", accts)
	}
	a := accts[0]
	if a.Provider != "openai" || a.AccountLabel != "codex@26f8567f25691822" || len(a.Windows) != 2 {
		t.Fatalf("%+v", a)
	}
	if a.Windows[0].Kind != "burst_5h" || *a.Windows[0].UsedPct != 42.5 || a.Windows[0].ResetsAt == "" || a.Windows[0].Source != "measured" {
		t.Fatalf("w0 %+v", a.Windows[0])
	}
	if a.Windows[1].Kind != "weekly" || a.Windows[1].ResetsAt != "2026-11-13T03:00:00Z" {
		t.Fatalf("w1 %+v", a.Windows[1])
	}
	if len(Read(t.TempDir(), "box")) != 0 {
		t.Fatal("no files must give empty accounts")
	}
}

func writeLocal(t *testing.T, home, rel, data string) string {
	t.Helper()
	file := filepath.Join(home, rel)
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestMultiProviderPrivacyAndPartialCoverage(t *testing.T) {
	home := t.TempDir()
	writeLocal(t, home, ".claude/usage.json", `{
		"five_hour":{"utilization":40,"resets_at":"2026-12-10T14:20:00+02:00"},
		"seven_day":{"utilization":0,"resets_at":"private@example.com"},
		"email":"private@example.com","access_token":"fixture-secret"
	}`)
	writeLocal(t, home, ".pi/agent/sessions/work/project.jsonl", `{"type":"custom","customType":"quota","data":{"rate_limits":{"primary":{"used_percent":25,"window_minutes":300}}}}
{"type":"message","message":{"usage":{"totalTokens":999},"content":"fixture-secret"}}
invalid JSON`)
	writeLocal(t, home, ".gemini/quota.json", `{"buckets":[{"modelId":"private@example.com","remainingFraction":0.25,"resetTime":"2026-12-10T00:00:00Z"},{"remainingFraction":-1},{"remainingAmount":"123"}]}`)
	writeLocal(t, home, ".codex/sessions/corrupt.jsonl", "broken")
	accounts := Read(home, "private@example.com")
	if len(accounts) != 3 {
		t.Fatalf("accounts = %+v", accounts)
	}
	assertWindow := func(a proto.QuotaAccount, provider string, i int, kind string, used float64, reset string) {
		t.Helper()
		if a.Provider != provider || i >= len(a.Windows) {
			t.Fatalf("account = %+v", a)
		}
		w := a.Windows[i]
		if w.Kind != kind || w.UsedPct == nil || *w.UsedPct != used || w.ResetsAt != reset || w.Source != "measured" {
			t.Fatalf("invalid %s window: %+v", provider, w)
		}
	}
	assertWindow(accounts[0], "anthropic", 0, "burst_5h", 40, "2026-12-10T12:20:00Z")
	assertWindow(accounts[0], "anthropic", 1, "weekly", 0, "")
	assertWindow(accounts[1], "pi", 0, "burst_5h", 25, "")
	assertWindow(accounts[2], "google", 0, "daily", 75, "2026-12-10T00:00:00Z")
	if len(accounts[2].Windows) != 1 {
		t.Fatal("invalid buckets produced windows")
	}
	b, err := json.Marshal(accounts)
	if err != nil || strings.Contains(string(b), "private") || strings.Contains(string(b), "fixture-secret") || strings.Contains(string(b), home) {
		t.Fatal("quota projection included private data")
	}
}

func TestClaudeRateEventAndUnreadableObservations(t *testing.T) {
	home := t.TempDir()
	good := writeLocal(t, home, ".claude/projects/one/session.jsonl", `{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"seven_day","utilization":0.5,"resetsAt":1800000000}}`)
	if err := os.Chtimes(good, time.Unix(0, 0), time.Unix(0, 0)); err != nil {
		t.Fatal(err)
	}
	writeLocal(t, home, ".claude/projects/two/session.jsonl", `{"rate_limits":{"five_hour":{"used_percentage":101}}}`)
	writeLocal(t, home, ".claude/worktrees/project/usage.json", `{"windows":[{"kind":"weekly","used_pct":100}]}`)
	fake := writeLocal(t, home, ".pi/agent/auth.json", `{"rate_limits":{"daily":{"used_percent":90}}}`)
	if err := os.Symlink(fake, filepath.Join(home, ".pi/usage.json")); err != nil {
		t.Fatal(err)
	}
	writeLocal(t, home, ".gemini/quota.json", `{"buckets":[{"resetTime":"private@example.com"}]}`)
	accounts := Read(home, "box")
	if len(accounts) != 1 || len(accounts[0].Windows) != 1 {
		t.Fatalf("accounts = %+v", accounts)
	}
	used := 50.0
	want := proto.QuotaWindow{Kind: "weekly", UsedPct: &used, ResetsAt: "2027-01-15T08:00:00Z", Source: "measured"}
	if !reflect.DeepEqual(accounts[0].Windows[0], want) {
		t.Fatalf("window = %+v", accounts[0].Windows[0])
	}
}

func TestPiExplicitWindowsAndUsageOnlySessions(t *testing.T) {
	home := t.TempDir()
	session := ".pi/agent/sessions/work/session.jsonl"
	writeLocal(t, home, session, `{"type":"message","message":{"role":"assistant","usage":{"totalTokens":12345}}}`)
	if accounts := Read(home, "box"); len(accounts) != 0 {
		t.Fatal("token totals alone do not establish quota consumption")
	}
	writeLocal(t, home, session, `{"type":"custom","customType":"quota","data":{"windows":[{"kind":"weekly","limit":200,"remaining":0},{"kind":"daily","remaining":20},{"kind":"private-name","used_pct":20},{"kind":"monthly","used_pct":20,"source":"estimated"}]}}`)
	accounts := Read(home, "box")
	if len(accounts) != 1 || len(accounts[0].Windows) != 1 {
		t.Fatalf("accounts = %+v", accounts)
	}
	w := accounts[0].Windows[0]
	if w.Kind != "weekly" || w.UsedPct == nil || *w.UsedPct != 100 || w.Source != "measured" {
		t.Fatalf("window = %+v", w)
	}
}
