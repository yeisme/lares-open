package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lares/node/internal/proto"
)

var probeNow = time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

func byRuntime(items []AgentQuota) map[string]AgentQuota {
	m := map[string]AgentQuota{}
	for _, q := range items {
		m[q.Runtime] = q
	}
	return m
}

func TestNativeAgentsAlwaysReportsAllSevenInOrder(t *testing.T) {
	// An empty home: every runtime is unconfigured (no CLI, no state dir) unless the
	// developer machine happens to have the CLI on PATH, which is still "configured".
	home := t.TempDir()
	items := NativeAgents(home, "private-hostname", "local", probeNow)
	if len(items) != 7 {
		t.Fatalf("items = %d", len(items))
	}
	for i, want := range NativeRuntimeIds {
		if items[i].Runtime != want {
			t.Fatalf("order[%d] = %s, want %s", i, items[i].Runtime, want)
		}
	}
	m := byRuntime(items)
	if !m["agy"].SupportsSwarm || !m["kimi"].SupportsSwarm {
		t.Fatal("only agy and kimi support native swarm")
	}
	for _, r := range []string{"claude_code", "codex", "pi", "gemini", "ollama"} {
		if m[r].SupportsSwarm {
			t.Fatalf("%s must not claim native swarm", r)
		}
	}
	for _, q := range items {
		if q.DisplayName == "" || q.MachineRef != "local" || q.AccountLabel == "" || q.PrimaryWindowLabel == "" || q.Source == "" {
			t.Fatalf("incomplete item %+v", q)
		}
		if q.Status != StatusUnconfigured && q.Status != StatusIdle {
			t.Fatalf("status = %q for %s", q.Status, q.Runtime)
		}
	}
	// No Magpie anywhere, ever.
	b, _ := json.Marshal(items)
	if strings.Contains(strings.ToLower(string(b)), "magpie") {
		t.Fatal("magpie leaked into native quota")
	}
}

func TestNativeAgentsFoldsMeasuredWindowsIntoChartFields(t *testing.T) {
	home := t.TempDir()
	// claude: both windows measured -> active, primary = 5h (fuller)
	writeLocal(t, home, ".claude/usage.json", `{"five_hour":{"utilization":40,"resets_at":"2026-12-10T14:00:00Z"},"seven_day":{"utilization":10}}`)
	// codex: only 5h measured
	writeLocal(t, home, ".codex/sessions/2026/12/10/r.jsonl", `{"timestamp":"2026-12-10T11:00:00Z","payload":{"rate_limits":{"primary":{"used_percent":77.5,"window_minutes":300,"resets_at":"2026-12-10T15:00:00Z"}}}}`)
	// gemini: daily bucket -> no 5h/7d chart window, but still a live account
	writeLocal(t, home, ".gemini/quota.json", `{"buckets":[{"remainingFraction":0.5,"resetTime":"2026-12-11T00:00:00Z"}]}`)
	// pi: configured via its state dir only, no quota signal
	writeLocal(t, home, ".pi/agent/sessions/x/session.jsonl", `{"type":"message"}`)
	// ollama: state dir present
	writeLocal(t, home, ".ollama/models", "x")
	// kimi + agy: no state at all
	items := NativeAgents(home, "box", "mac-1", probeNow)
	m := byRuntime(items)

	c := m["claude_code"]
	if c.Status != StatusActive || c.Window5hPct == nil || *c.Window5hPct != 40 || c.Window7dPct == nil || *c.Window7dPct != 10 {
		t.Fatalf("claude = %+v", c)
	}
	if c.PrimaryUsedPct != 40 || c.PrimaryWindowLabel != "5h window" || c.ResetAt != "2026-12-10T14:00:00Z" || c.Source != "native_probe" {
		t.Fatalf("claude primary = %+v", c)
	}
	if c.AccountLabel != "claude@"+shortHash("box") {
		t.Fatalf("claude account label = %q", c.AccountLabel)
	}

	x := m["codex"]
	if x.Status != StatusActive || x.Window5hPct == nil || *x.Window5hPct != 77.5 || x.Window7dPct != nil || x.ResetAt != "2026-12-10T15:00:00Z" {
		t.Fatalf("codex = %+v", x)
	}
	if x.SecondarySummary != "7d window not reported" {
		t.Fatalf("codex secondary = %q", x.SecondarySummary)
	}

	g := m["gemini"]
	if g.Status != StatusIdle || g.Window5hPct != nil || g.Window7dPct != nil || g.SecondarySummary != "no live window reported" {
		t.Fatalf("gemini = %+v", g)
	}
	// gemini is configured through its state dir; source stays native_probe when an account exists.
	if g.Source != "native_probe" && g.Source != "local_runtime" {
		t.Fatalf("gemini source = %q", g.Source)
	}

	p := m["pi"]
	if p.Status != StatusIdle || p.Source != "local_runtime" && p.Source != "session_counter" && p.Source != "native_probe" {
		t.Fatalf("pi = %+v", p)
	}
	o := m["ollama"]
	if o.Status != StatusIdle || o.Source != "local_runtime" || o.PrimaryWindowLabel != "local" || o.TokensLimit != 0 {
		t.Fatalf("ollama = %+v", o)
	}
	// The hostname never leaks; only a digest prefix is shown.
	b, _ := json.Marshal(items)
	if strings.Contains(string(b), "box\"") || strings.Contains(string(b), home) {
		t.Fatal("private data leaked into native quota")
	}
}

func TestNativeAgentsPrimaryIsFullerWindowAndExpiredWindowsIgnored(t *testing.T) {
	home := t.TempDir()
	// 7d is fuller than 5h -> primary is 7d, reset follows 7d.
	writeLocal(t, home, ".claude/usage.json", `{"five_hour":{"utilization":5,"resets_at":"2026-12-10T13:00:00Z"},"seven_day":{"utilization":60,"resets_at":"2026-12-15T00:00:00Z"}}`)
	items := NativeAgents(home, "h", "local", probeNow)
	c := byRuntime(items)["claude_code"]
	if c.PrimaryWindowLabel != "7d window" || c.PrimaryUsedPct != 60 || c.ResetAt != "2026-12-15T00:00:00Z" || c.Status != StatusActive {
		t.Fatalf("primary = %+v", c)
	}
	// A 5h window that already reset says nothing; only 7d remains live.
	writeLocal(t, home, ".claude/usage.json", `{"five_hour":{"utilization":99,"resets_at":"2026-12-10T11:00:00Z"},"seven_day":{"utilization":20,"resets_at":"2026-12-15T00:00:00Z"}}`)
	items = NativeAgents(home, "h", "local", probeNow)
	c = byRuntime(items)["claude_code"]
	if c.Window5hPct != nil || c.Window7dPct == nil || *c.Window7dPct != 20 || c.PrimaryWindowLabel != "7d window" {
		t.Fatalf("expired 5h window = %+v", c)
	}
}

func TestApplyWindowsHandlesBadValues(t *testing.T) {
	pct := func(v float64) *float64 { return &v }
	q := &AgentQuota{Status: StatusIdle, PrimaryWindowLabel: "5h window"}
	applyWindows(q, []proto.QuotaWindow{
		{Kind: "burst_5h", UsedPct: pct(150)}, // out of range -> ignored
		{Kind: "weekly", UsedPct: nil},        // nil -> ignored
		{Kind: "daily", UsedPct: pct(30)},     // summarised, not charted
	}, probeNow)
	if q.Window5hPct != nil || q.Window7dPct != nil || q.Status != StatusIdle || q.PrimaryUsedPct != 0 {
		t.Fatalf("bad values folded: %+v", q)
	}
	if q.SecondarySummary != "no live window reported" {
		t.Fatalf("secondary = %q", q.SecondarySummary)
	}
}

func TestNativeAgentsReadsLegacyReadAccounts(t *testing.T) {
	// Ensure NativeAgents is additive: Read() still returns the same accounts.
	home := t.TempDir()
	writeLocal(t, home, ".claude/usage.json", `{"five_hour":{"utilization":40}}`)
	if accts := Read(home, "box"); len(accts) != 1 || accts[0].Provider != "anthropic" {
		t.Fatalf("legacy Read changed: %+v", accts)
	}
	if _, err := os.Stat(filepath.Join(home, ".claude", "usage.json")); err != nil {
		t.Fatal(err)
	}
}
