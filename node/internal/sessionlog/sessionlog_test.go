package sessionlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lares/node/internal/proto"
)

func TestReadPiTranscriptAndDiff(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".pi", "agent", "sessions", "--demo--")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	fp := filepath.Join(dir, "2026-11-25_sess1.jsonl")
	content := strings.Join([]string{
		`{"type":"session","id":"sess_pi_1","timestamp":"2026-11-25T01:00:00Z"}`,
		`{"type":"model_change","modelId":"gpt-6.2-coding","timestamp":"2026-11-25T01:00:01Z"}`,
		`{"type":"message","id":"m1","timestamp":"2026-11-25T01:00:02Z","message":{"role":"user","content":[{"type":"text","text":"修复终端 ANSI 配色"}]}}`,
		`{"type":"message","id":"m2","timestamp":"2026-11-25T01:00:05Z","message":{"role":"assistant","model":"gpt-6.2-coding","usage":{"input":1200,"output":240,"totalTokens":1440},"content":[{"type":"thinking","thinking":"先检查 ansi.ts 的 38;2 解析"},{"type":"toolCall","id":"call_1","name":"edit","arguments":{"path":"apps/web/src/pages/fleet/ansi.ts"}}]}}`,
		`{"type":"message","id":"m3","timestamp":"2026-11-25T01:00:07Z","message":{"role":"toolResult","toolCallId":"call_1","toolName":"edit","isError":false,"durationMs":85,"content":[{"type":"text","text":"Successfully edited ansi.ts"}],"details":{"diff":"- fast: 140\n+ fast: 120"}}}`,
		`{"type":"message","id":"m4","timestamp":"2026-11-25T01:00:10Z","message":{"role":"assistant","model":"gpt-6.2-coding","content":[{"type":"text","text":"已完成 256 色与 TrueColor 解析。"}]}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(fp, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := Read(home, "pi", fp, "path", 50)
	if err != nil {
		t.Fatalf("Read failed: %v", err)
	}
	if res.Model != "gpt-6.2-coding" || res.SessionID != "sess_pi_1" {
		t.Fatalf("unexpected header: %+v", res)
	}
	if len(res.Items) != 5 {
		t.Fatalf("expected 5 items, got %d: %+v", len(res.Items), res.Items)
	}
	if res.Items[0].Kind != "user" || res.Items[0].Text != "修复终端 ANSI 配色" {
		t.Fatalf("unexpected item 0: %+v", res.Items[0])
	}
	if res.Items[1].Kind != "thinking" || res.Items[2].Kind != "tool_call" || res.Items[2].DiffPath != "apps/web/src/pages/fleet/ansi.ts" {
		t.Fatalf("unexpected thinking/tool_call: %+v %+v", res.Items[1], res.Items[2])
	}
	if res.Items[3].Kind != "tool_result" || !strings.Contains(res.Items[3].DiffText, "+ fast: 120") {
		t.Fatalf("unexpected tool_result: %+v", res.Items[3])
	}
	if res.Items[4].Kind != "assistant" || !strings.Contains(res.Items[4].Text, "TrueColor") {
		t.Fatalf("unexpected assistant: %+v", res.Items[4])
	}
}

func TestReadCodexBySessionIDAndClaudeEdit(t *testing.T) {
	home := t.TempDir()
	codexDir := filepath.Join(home, ".codex", "sessions", "2026", "11", "25")
	if err := os.MkdirAll(codexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	codexFile := filepath.Join(codexDir, "rollout-2026-11-25-sess-codex-42.jsonl")
	codexData := strings.Join([]string{
		`{"type":"session_meta","timestamp":"2026-11-25T02:00:00Z","payload":{"session_id":"sess-codex-42"}}`,
		`{"type":"event_msg","timestamp":"2026-11-25T02:00:01Z","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u1","text":"检查 diff"}}}`,
		`{"type":"response_item","timestamp":"2026-11-25T02:00:03Z","payload":{"type":"message","id":"a1","role":"assistant","content":[{"type":"output_text","text":"diff 干净，无冲突。"}]}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(codexFile, []byte(codexData), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := Read(home, "codex", "sess-codex-42", "id", 50)
	if err != nil {
		t.Fatalf("codex read by id failed: %v", err)
	}
	if len(res.Items) != 2 || res.Items[1].Text != "diff 干净，无冲突。" {
		t.Fatalf("unexpected codex items: %+v", res.Items)
	}

	claudeDir := filepath.Join(home, ".claude", "projects", "demo")
	if err := os.MkdirAll(claudeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	claudeFile := filepath.Join(claudeDir, "abc.jsonl")
	claudeData := strings.Join([]string{
		`{"type":"user","uuid":"cu1","sessionId":"c1","message":{"role":"user","content":"改端口"}}`,
		`{"type":"assistant","uuid":"ca1","sessionId":"c1","message":{"model":"claude-opus","content":[{"type":"tool_use","id":"tu1","name":"Edit","input":{"file_path":"src/main.ts","old_string":"port: 3000","new_string":"port: 4400"}}]}}`,
	}, "\n") + "\n"
	if err := os.WriteFile(claudeFile, []byte(claudeData), 0o644); err != nil {
		t.Fatal(err)
	}
	cres, err := Read(home, "claude", claudeFile, "path", 50)
	if err != nil {
		t.Fatalf("claude read failed: %v", err)
	}
	if len(cres.Items) != 2 || !strings.Contains(cres.Items[1].DiffText, "+ port: 4400") {
		t.Fatalf("unexpected claude items: %+v", cres.Items)
	}
}

func TestSecurityBlocksOutsideAllowlistAndSensitive(t *testing.T) {
	home := t.TempDir()
	outside := filepath.Join(home, "secret.jsonl")
	_ = os.WriteFile(outside, []byte(`{"type":"session"}`+"\n"), 0o644)

	_, err := Read(home, "pi", outside, "path", 20)
	if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeForbidden {
		t.Fatalf("expected forbidden for outside file, got %v", err)
	}

	envFile := filepath.Join(home, ".ssh", "id_rsa")
	_, err = Read(home, "pi", envFile, "path", 20)
	if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeSensitiveBlocked {
		t.Fatalf("expected sensitive_blocked for .ssh path, got %v", err)
	}

	// Symlink escape test
	piDir := filepath.Join(home, ".pi", "agent", "sessions")
	_ = os.MkdirAll(piDir, 0o755)
	link := filepath.Join(piDir, "escape.jsonl")
	if err := os.Symlink(outside, link); err == nil {
		_, err = Read(home, "pi", link, "path", 20)
		if pe, ok := err.(*proto.Error); !ok || pe.Code != proto.CodeForbidden {
			t.Fatalf("expected forbidden for symlink escape, got %v", err)
		}
	}
}
