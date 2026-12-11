package quota

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"lares/node/internal/proto"
)

// Native 7-agent quota (Mira v7). This is a pure local probe of each agent's own
// session/usage records and the presence of its CLI + credentials on this machine.
// It never calls a gateway, never reads prompts, and never exports source text.
// ZERO Magpie: the only inputs are the agent CLIs and their local state.

// NativeRuntimeIds is the fixed, ordered set of runtimes the workbench shows.
var NativeRuntimeIds = []string{"agy", "kimi", "claude_code", "codex", "gemini", "pi", "ollama"}

// Quota status values.
const (
	StatusActive       = "active"       // a live window was measured
	StatusIdle         = "idle"         // configured, but no live window observed
	StatusUnconfigured = "unconfigured" // CLI missing or no local account state
)

// AgentQuota is the per-runtime native quota snapshot (contract:
// NativeAgentQuotaItem, extended with the raw window numbers the UI charts).
type AgentQuota struct {
	Runtime            string   `json:"runtime"`
	DisplayName        string   `json:"display_name"`
	MachineRef         string   `json:"machine_ref"`
	AccountLabel       string   `json:"account_label"`
	Status             string   `json:"status"` // active | idle | unconfigured
	SupportsSwarm      bool     `json:"supports_swarm"`
	Window5hPct        *float64 `json:"window_5h_pct,omitempty"`
	Window7dPct        *float64 `json:"window_7d_pct,omitempty"`
	ResetAt            string   `json:"reset_at,omitempty"`
	TokensUsed         int64    `json:"tokens_used"`
	TokensLimit        int64    `json:"tokens_limit"`
	PrimaryWindowLabel string   `json:"primary_window_label"`
	PrimaryUsedPct     float64  `json:"primary_used_pct"`
	SecondarySummary   string   `json:"secondary_summary"`
	TodayTokens        int64    `json:"today_tokens"`
	Source             string   `json:"source"` // native_probe | session_counter | local_runtime
}

// nativeProvider maps a contract runtime id to the local probe inputs.
type nativeProvider struct {
	runtime       string
	display       string
	cli           []string // candidate binaries on PATH
	homeDirs      []string // local state dirs whose presence means "configured"
	supportsSwarm bool
	provider      string // matches the legacy providers[] name when one exists
}

var nativeProviders = []nativeProvider{
	{"agy", "Antigravity", []string{"agy", "antigravity"}, []string{".antigravity", ".agy"}, true, ""},
	{"kimi", "Kimi Code", []string{"kimi", "kimi-code"}, []string{".kimi", ".kimi-code"}, true, ""},
	{"claude_code", "Claude Code", []string{"claude"}, []string{".claude"}, false, "anthropic"},
	{"codex", "Codex", []string{"codex"}, []string{".codex"}, false, "openai"},
	{"gemini", "Gemini CLI", []string{"gemini"}, []string{".gemini"}, false, "google"},
	{"pi", "Pi", []string{"pi"}, []string{".pi"}, false, "pi"},
	{"ollama", "Ollama", []string{"ollama"}, []string{".ollama"}, false, ""},
}

func cliOnPath(candidates []string) (string, bool) {
	for _, c := range candidates {
		if p, err := exec.LookPath(c); err == nil {
			return p, true
		}
	}
	return "", false
}

func hasAnyDir(home string, dirs []string) bool {
	for _, d := range dirs {
		if st, err := os.Stat(filepath.Join(home, d)); err == nil && st.IsDir() {
			return true
		}
	}
	return false
}

// NativeAgents probes all 7 runtimes and returns one entry per runtime, always in
// NativeRuntimeIds order. machineRef labels the host; hostname is hashed like Read().
func NativeAgents(home, hostname, machineRef string, now time.Time) []AgentQuota {
	accounts := Read(home, hostname)
	byProvider := map[string]proto.QuotaAccount{}
	for _, a := range accounts {
		// Keep the account with the most windows when a provider has several.
		if prev, ok := byProvider[a.Provider]; !ok || len(a.Windows) > len(prev.Windows) {
			byProvider[a.Provider] = a
		}
	}
	hostLabel := shortHash(hostname)
	out := make([]AgentQuota, 0, len(nativeProviders))
	for _, p := range nativeProviders {
		q := AgentQuota{
			Runtime: p.runtime, DisplayName: p.display, MachineRef: machineRef,
			AccountLabel: p.runtime + "@" + hostLabel, Status: StatusUnconfigured,
			SupportsSwarm: p.supportsSwarm, PrimaryWindowLabel: "5h window", Source: "native_probe",
		}
		_, cliFound := cliOnPath(p.cli)
		configured := cliFound || hasAnyDir(home, p.homeDirs)
		if !configured {
			out = append(out, q)
			continue
		}
		q.Status = StatusIdle
		if cliFound {
			q.Source = "local_runtime"
		}
		if p.provider != "" {
			if acct, ok := byProvider[p.provider]; ok {
				q.AccountLabel = acct.AccountLabel
				q.Source = "native_probe"
				applyWindows(&q, acct.Windows, now)
			}
		}
		if p.runtime == "ollama" {
			// Ollama is a local runtime: unlimited by nature, never a cloud quota.
			q.Source = "local_runtime"
			q.PrimaryWindowLabel = "local"
			q.TokensLimit = 0
			q.Status = StatusIdle
		}
		out = append(out, q)
	}
	return out
}

// applyWindows folds measured windows into the 5h/7d chart fields and marks active.
func applyWindows(q *AgentQuota, windows []proto.QuotaWindow, now time.Time) {
	for _, w := range windows {
		pct := w.UsedPct
		if pct == nil || *pct < 0 || *pct > 100 {
			continue
		}
		if w.ResetsAt != "" {
			if t, err := time.Parse(time.RFC3339, w.ResetsAt); err == nil && t.Before(now) {
				continue // expired windows say nothing about the current budget
			}
		}
		switch w.Kind {
		case "burst_5h":
			v := *pct
			q.Window5hPct = &v
		case "weekly":
			v := *pct
			q.Window7dPct = &v
		default:
			// daily / monthly / credits are summarised, not charted
		}
	}
	// Primary = the fullest live window; reset follows it.
	primary := q.Window5hPct
	label := "5h window"
	if q.Window7dPct != nil && (primary == nil || *q.Window7dPct > *primary) {
		primary, label = q.Window7dPct, "7d window"
	}
	if primary != nil {
		q.PrimaryUsedPct = *primary
		q.PrimaryWindowLabel = label
		q.Status = StatusActive
		q.ResetAt = resetFor(windows, label, now)
	}
	q.SecondarySummary = secondarySummary(q)
}

func resetFor(windows []proto.QuotaWindow, label string, now time.Time) string {
	kind := "burst_5h"
	if label == "7d window" {
		kind = "weekly"
	}
	for _, w := range windows {
		if w.Kind != kind || w.ResetsAt == "" {
			continue
		}
		if t, err := time.Parse(time.RFC3339, w.ResetsAt); err == nil && t.After(now) {
			return w.ResetsAt
		}
	}
	return ""
}

func secondarySummary(q *AgentQuota) string {
	switch {
	case q.Window5hPct != nil && q.Window7dPct != nil:
		return ""
	case q.Window5hPct != nil:
		return "7d window not reported"
	case q.Window7dPct != nil:
		return "5h window not reported"
	default:
		return "no live window reported"
	}
}

// shortHash mirrors the account-label hashing in Read(): a hostname can contain a
// person's name, so only a stable prefix of its digest is ever shown.
func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

// MarshalCompact is a convenience for tests and the RPC layer.
func MarshalCompact(items []AgentQuota) string {
	b, _ := json.Marshal(items)
	return string(b)
}

// Probing every agent's session tree can take seconds on a busy home directory,
// so the RPC layer serves a short-lived cache. It is keyed by (home, hostname,
// machine_ref) and only caches the expensive local read; timestamps are refreshed
// on every call so the UI never sees a stale "now".
const cacheTTL = 30 * time.Second

var (
	cacheMu   sync.Mutex
	cacheKey  string
	cacheAt   time.Time
	cacheRows []AgentQuota
)

// Cached is NativeAgents behind a cacheTTL cache; window liveness is re-evaluated
// against `now` on every call so expired windows drop out immediately.
func Cached(home, hostname, machineRef string, now time.Time) []AgentQuota {
	key := home + "\x00" + hostname + "\x00" + machineRef
	cacheMu.Lock()
	defer cacheMu.Unlock()
	if key == cacheKey && now.Sub(cacheAt) < cacheTTL && len(cacheRows) == len(nativeProviders) {
		rows := make([]AgentQuota, len(cacheRows))
		copy(rows, cacheRows)
		return rows
	}
	rows := NativeAgents(home, hostname, machineRef, now)
	cacheKey, cacheAt, cacheRows = key, now, rows
	out := make([]AgentQuota, len(rows))
	copy(out, rows)
	return out
}
