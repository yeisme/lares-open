package enrich

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"lares/node/internal/proto"
)

func TestIncrementalByteOffsetAppendAndO1Cache(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".claude", "projects", "demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fp := filepath.Join(dir, "sess1.jsonl")
	initial := strings.Join([]string{
		`{"type":"summary","summary":"Fix fleet terminal stream"}`,
		`{"type":"user","uuid":"u1","message":{"role":"user","content":"Inspect server/stream.go and fix raw PTY"}}`,
		`{"type":"assistant","uuid":"a1","message":{"usage":{"input_tokens":200,"output_tokens":50,"cache_read_input_tokens":800},"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"node/internal/server/stream.go"}},{"type":"tool_use","id":"t2","name":"Grep","input":{"pattern":"SubscribeRaw"}}]}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(fp, []byte(initial), 0o644); err != nil {
		t.Fatal(err)
	}

	eng := New()
	res1, err := eng.Read(home, "claude", fp)
	if err != nil {
		t.Fatalf("first Read failed: %v", err)
	}
	resolved, _ := filepath.EvalSymlinks(fp)
	off1, reads1, ok := eng.Stats(resolved)
	if !ok || reads1 != 1 || off1 != int64(len(initial)) {
		t.Fatalf("expected reads=1 offset=%d, got ok=%v reads=%d offset=%d", len(initial), ok, reads1, off1)
	}
	if res1.Brief.SessionTitle != "Fix fleet terminal stream" {
		t.Fatalf("unexpected title: %q", res1.Brief.SessionTitle)
	}
	if res1.Metrics.Turns != 1 || res1.Metrics.InputTokens != 200 || res1.Metrics.OutputTokens != 50 || res1.Metrics.CacheReadTokens != 800 {
		t.Fatalf("unexpected metrics after read 1: %+v", res1.Metrics)
	}
	if res1.Metrics.CacheHitPct != 80.0 {
		t.Fatalf("expected CacheHitPct=80.0, got %v", res1.Metrics.CacheHitPct)
	}
	if res1.Metrics.ToolMix["read"] != 1 || res1.Metrics.ToolMix["search"] != 1 {
		t.Fatalf("unexpected tool mix: %+v", res1.Metrics.ToolMix)
	}

	// Second read on unchanged file MUST be O(1) without reopening/reading the file.
	res2, err := eng.Read(home, "claude", fp)
	if err != nil {
		t.Fatalf("second Read failed: %v", err)
	}
	off2, reads2, _ := eng.Stats(resolved)
	if reads2 != 1 || off2 != off1 {
		t.Fatalf("expected O(1) cache hit with reads=1, got reads=%d offset=%d", reads2, off2)
	}
	if res2.Metrics.Turns != res1.Metrics.Turns || res2.Metrics.CacheHitPct != res1.Metrics.CacheHitPct {
		t.Fatalf("cached result mismatch: %+v vs %+v", res2, res1)
	}

	// Append a partial trailing JSON line first: offset must NOT advance past incomplete JSON.
	partial := `{"type":"user","uuid":"u2","message":{"role":"user","content":"Add tests`
	f, err := os.OpenFile(fp, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(partial); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	resPartial, err := eng.Read(home, "claude", fp)
	if err != nil {
		t.Fatalf("partial Read failed: %v", err)
	}
	offPartial, _, _ := eng.Stats(resolved)
	if offPartial != off1 || resPartial.Metrics.Turns != 1 {
		t.Fatalf("partial trailing line should not advance offset: off=%d (want %d), turns=%d", offPartial, off1, resPartial.Metrics.Turns)
	}

	// Complete the line + append an assistant turn with more tools and tokens.
	rest := ` for enrich"}}` + "\n" +
		`{"type":"assistant","uuid":"a2","message":{"usage":{"input_tokens":300,"output_tokens":100,"cache_read_input_tokens":700},"content":[{"type":"tool_use","id":"t3","name":"Edit","input":{"file_path":"node/internal/enrich/enrich.go"}},{"type":"tool_use","id":"t4","name":"Bash","input":{"command":"go test ./..."}},{"type":"tool_use","id":"t5","name":"mcp__gitea__list_issues","input":{}}]}}` + "\n"
	f, err = os.OpenFile(fp, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(rest); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	res3, err := eng.Read(home, "claude", fp)
	if err != nil {
		t.Fatalf("incremental Read failed: %v", err)
	}
	off3, _, _ := eng.Stats(resolved)
	wantSize := int64(len(initial) + len(partial) + len(rest))
	if off3 != wantSize {
		t.Fatalf("expected offset=%d, got %d", wantSize, off3)
	}
	if res3.Metrics.Turns != 2 {
		t.Fatalf("expected 2 turns, got %d", res3.Metrics.Turns)
	}
	if res3.Metrics.InputTokens != 500 || res3.Metrics.OutputTokens != 150 || res3.Metrics.CacheReadTokens != 1500 {
		t.Fatalf("unexpected accumulated tokens: %+v", res3.Metrics)
	}
	if res3.Metrics.CacheHitPct != 75.0 {
		t.Fatalf("expected CacheHitPct=75.0, got %v", res3.Metrics.CacheHitPct)
	}
	if res3.Metrics.ToolMix["edit"] != 1 || res3.Metrics.ToolMix["bash"] != 1 || res3.Metrics.ToolMix["mcp"] != 1 {
		t.Fatalf("unexpected accumulated tool mix: %+v", res3.Metrics.ToolMix)
	}
	if len(res3.Brief.RecentActions) != 3 {
		t.Fatalf("expected <=3 recent actions, got %d: %v", len(res3.Brief.RecentActions), res3.Brief.RecentActions)
	}
	if !strings.HasPrefix(res3.Brief.RecentActions[2], "mcp__gitea__list_issues") {
		t.Fatalf("expected latest action to be mcp tool, got %v", res3.Brief.RecentActions)
	}
	if res3.Brief.TaskBrief != "Add tests for enrich" {
		t.Fatalf("unexpected task brief: %q", res3.Brief.TaskBrief)
	}
}

func TestToolMixBucketingAndBriefTruncation(t *testing.T) {
	cases := map[string]string{
		"Read":                   "read",
		"read_file":              "read",
		"ls":                     "read",
		"Edit":                   "edit",
		"apply_patch":            "edit",
		"write_to_file":          "edit",
		"Bash":                   "bash",
		"exec_command":           "bash",
		"Grep":                   "search",
		"Glob":                   "search",
		"web_search":             "search",
		"mcp__cloudflare__query": "mcp",
		"mcp_linear_issue":       "mcp",
		"TodoWrite":              "other",
		"":                       "other",
	}
	for tool, want := range cases {
		if got := BucketTool(tool); got != want {
			t.Errorf("BucketTool(%q) = %q, want %q", tool, got, want)
		}
	}

	home := t.TempDir()
	dir := filepath.Join(home, ".pi", "agent", "sessions", "demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fp := filepath.Join(dir, "pi_trunc.jsonl")
	longPrompt := strings.Repeat("修复多机终端链路与缓存命中率指标统计功能", 12) // > 140 runes
	content := strings.Join([]string{
		`{"type":"session","id":"s1","timestamp":"2026-11-30T01:00:00Z"}`,
		`{"type":"message","id":"m1","message":{"role":"user","content":[{"type":"text","text":"` + longPrompt + `"}]}}`,
		`{"type":"message","id":"m2","message":{"role":"assistant","usage":{"input":100,"output":40,"cacheRead":300},"content":[{"type":"toolCall","name":"read","arguments":{"path":"a.go"}},{"type":"toolCall","name":"edit","arguments":{"path":"b.go"}},{"type":"toolCall","name":"bash","arguments":{"command":"go test"}},{"type":"toolCall","name":"custom_thing","arguments":{}}]}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(fp, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	eng := New()
	res, err := eng.Read(home, "pi", fp)
	if err != nil {
		t.Fatalf("pi Read failed: %v", err)
	}
	if n := utf8.RuneCountInString(res.Brief.TaskBrief); n != 140 {
		t.Fatalf("expected TaskBrief truncated to exactly 140 runes, got %d: %q", n, res.Brief.TaskBrief)
	}
	if !strings.HasSuffix(res.Brief.TaskBrief, "…") {
		t.Fatalf("expected TaskBrief to end with ellipsis, got %q", res.Brief.TaskBrief)
	}
	if len(res.Brief.RecentActions) != 3 {
		t.Fatalf("expected 3 recent actions, got %d: %v", len(res.Brief.RecentActions), res.Brief.RecentActions)
	}
	if res.Metrics.CacheHitPct != 75.0 {
		t.Fatalf("expected pi CacheHitPct=75.0, got %v", res.Metrics.CacheHitPct)
	}
	if res.Metrics.ToolMix["read"] != 1 || res.Metrics.ToolMix["edit"] != 1 || res.Metrics.ToolMix["bash"] != 1 || res.Metrics.ToolMix["other"] != 1 {
		t.Fatalf("unexpected pi tool mix: %+v", res.Metrics.ToolMix)
	}
}

func TestCodexMetricsAndCacheHitPct(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".codex", "sessions", "2026", "11", "30")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fp := filepath.Join(dir, "rollout-codex-1.jsonl")
	content := strings.Join([]string{
		`{"type":"session_meta","payload":{"session_id":"cx1","title":"Codex session"}}`,
		`{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","text":"Run tests and patch"}}}`,
		`{"type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\"cmd\":\"go test ./...\"}"}}`,
		`{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"FileChange","path":"node/internal/enrich/enrich.go"}}}`,
		`{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1000,"cached_input_tokens":750,"output_tokens":120}}}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(fp, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	eng := New()
	res, err := eng.Read(home, "codex", fp)
	if err != nil {
		t.Fatalf("codex Read failed: %v", err)
	}
	if res.Brief.SessionTitle != "Codex session" || res.Metrics.Turns != 1 {
		t.Fatalf("unexpected codex brief/turns: %+v %+v", res.Brief, res.Metrics)
	}
	if res.Metrics.InputTokens != 250 || res.Metrics.CacheReadTokens != 750 || res.Metrics.OutputTokens != 120 {
		t.Fatalf("unexpected codex tokens: %+v", res.Metrics)
	}
	if res.Metrics.CacheHitPct != 75.0 {
		t.Fatalf("expected codex CacheHitPct=75.0, got %v", res.Metrics.CacheHitPct)
	}
	if res.Metrics.ToolMix["bash"] != 1 || res.Metrics.ToolMix["edit"] != 1 {
		t.Fatalf("unexpected codex tool mix: %+v", res.Metrics.ToolMix)
	}
}

func TestSecurityRejectsSensitiveAndOutsidePaths(t *testing.T) {
	home := t.TempDir()
	eng := New()

	if _, err := eng.Read(home, "claude", filepath.Join(home, ".ssh", "id_rsa")); err == nil {
		t.Fatal("expected error for .ssh path")
	} else if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeSensitiveBlocked {
		t.Fatalf("expected sensitive_blocked, got %v", err)
	}

	if _, err := eng.Read(home, "claude", filepath.Join(home, ".claude", "projects", "note.txt")); err == nil {
		t.Fatal("expected error for non-jsonl")
	} else if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeForbidden {
		t.Fatalf("expected forbidden for non-jsonl, got %v", err)
	}

	outside := filepath.Join(home, "outside.jsonl")
	_ = os.WriteFile(outside, []byte(`{"type":"summary","summary":"x"}`+"\n"), 0o644)
	if _, err := eng.Read(home, "claude", outside); err == nil {
		t.Fatal("expected error for outside path")
	} else if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeForbidden {
		t.Fatalf("expected forbidden for outside path, got %v", err)
	}

	claudeDir := filepath.Join(home, ".claude", "projects")
	_ = os.MkdirAll(claudeDir, 0o755)
	link := filepath.Join(claudeDir, "escape.jsonl")
	if err := os.Symlink(outside, link); err == nil {
		if _, err := eng.Read(home, "claude", link); err == nil {
			t.Fatal("expected error for symlink escape")
		} else if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeForbidden {
			t.Fatalf("expected forbidden for symlink escape, got %v", err)
		}
	}
}
