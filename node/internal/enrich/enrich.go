// Package enrich provides an incremental byte-offset JSONL reader that
// extracts compact session briefs and pane metrics from Claude, Codex, and Pi
// session logs in O(1) when files are unchanged.
package enrich

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"lares/node/internal/proto"
)

const (
	maxTaskBriefRunes = 140
	maxTitleRunes     = 80
	maxActionRunes    = 100
	maxRecentActions  = 3
	maxFileBytes      = 128 << 20 // 128 MiB safety cap
	maxLineBytes      = 4 << 20   // 4 MiB per-line cap
	defaultMaxEntries = 256
)

// SessionBrief summarizes the active session for fleet cards and inspection.
type SessionBrief struct {
	SessionTitle  string   `json:"session_title,omitempty"`
	TaskBrief     string   `json:"task_brief,omitempty"`
	RecentActions []string `json:"recent_actions,omitempty"`
}

// PaneMetrics aggregates incremental turn, tool mix, and token usage metrics.
type PaneMetrics struct {
	Turns           int            `json:"turns"`
	ToolMix         map[string]int `json:"tool_mix"`
	InputTokens     int64          `json:"input_tokens"`
	OutputTokens    int64          `json:"output_tokens"`
	CacheReadTokens int64          `json:"cache_read_tokens"`
	CacheHitPct     float64        `json:"cache_hit_pct"`
}

// ReadResult is returned by metrics.read.
type ReadResult struct {
	Brief   SessionBrief `json:"brief"`
	Metrics PaneMetrics  `json:"metrics"`
}

type fileState struct {
	path      string
	runtime   string
	offset    int64
	modTime   time.Time
	brief     SessionBrief
	metrics   PaneMetrics
	readCount int
}

// Engine caches per-file byte offsets and accumulated metrics so unchanged
// session logs are served in O(1) without reopening or re-scanning the file.
type Engine struct {
	mu         sync.Mutex
	maxEntries int
	entries    map[string]*fileState
}

// New creates an incremental enrichment engine.
func New() *Engine {
	return &Engine{
		maxEntries: defaultMaxEntries,
		entries:    make(map[string]*fileState),
	}
}

func newToolMix() map[string]int {
	return map[string]int{
		"read":   0,
		"edit":   0,
		"bash":   0,
		"search": 0,
		"mcp":    0,
		"other":  0,
	}
}

func cloneResult(st *fileState) ReadResult {
	mix := make(map[string]int, len(st.metrics.ToolMix))
	for k, v := range st.metrics.ToolMix {
		mix[k] = v
	}
	var actions []string
	if len(st.brief.RecentActions) > 0 {
		actions = make([]string, len(st.brief.RecentActions))
		copy(actions, st.brief.RecentActions)
	}
	m := st.metrics
	m.ToolMix = mix
	b := st.brief
	b.RecentActions = actions
	return ReadResult{Brief: b, Metrics: m}
}

// Stats returns the cached byte offset and file read count for a resolved path.
func (e *Engine) Stats(resolvedPath string) (offset int64, reads int, ok bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	st, exists := e.entries[filepath.Clean(resolvedPath)]
	if !exists {
		return 0, 0, false
	}
	return st.offset, st.readCount, true
}

func allowedRoots(home string) []string {
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	return []string{
		filepath.Join(home, ".pi", "agent", "sessions"),
		filepath.Join(home, ".claude", "projects"),
		filepath.Join(home, ".codex", "sessions"),
	}
}

func isSensitive(p string) bool {
	low := strings.ToLower(filepath.ToSlash(p))
	base := strings.ToLower(filepath.Base(p))
	if strings.Contains(low, "/.ssh/") || strings.HasSuffix(low, "/.ssh") {
		return true
	}
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		return true
	}
	if strings.HasSuffix(base, ".pem") || strings.HasSuffix(base, ".key") || strings.HasSuffix(base, ".p12") {
		return true
	}
	return false
}

func resolveSessionPath(home, sessionPath string) (string, error) {
	if sessionPath == "" || strings.ContainsRune(sessionPath, 0) {
		return "", proto.Errf(proto.CodeInvalidArgument, "session_path required")
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	if isSensitive(sessionPath) {
		return "", proto.Errf(proto.CodeSensitiveBlocked, "sensitive path blocked")
	}
	candidate := sessionPath
	if strings.HasPrefix(candidate, "~/") {
		candidate = filepath.Join(home, strings.TrimPrefix(candidate, "~/"))
	}
	candidate = filepath.Clean(candidate)
	if !strings.HasSuffix(strings.ToLower(candidate), ".jsonl") {
		return "", proto.Errf(proto.CodeForbidden, "only .jsonl session files are allowed")
	}

	evalTarget, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		if os.IsNotExist(err) {
			return "", proto.Errf(proto.CodeNotFound, "session file not found")
		}
		return "", proto.Errf(proto.CodeInvalidArgument, "cannot resolve session file")
	}
	evalTarget = filepath.Clean(evalTarget)
	if isSensitive(evalTarget) {
		return "", proto.Errf(proto.CodeSensitiveBlocked, "sensitive path blocked")
	}
	if !strings.HasSuffix(strings.ToLower(evalTarget), ".jsonl") {
		return "", proto.Errf(proto.CodeForbidden, "only .jsonl session files are allowed")
	}

	for _, root := range allowedRoots(home) {
		evalRoot, rerr := filepath.EvalSymlinks(root)
		if rerr != nil {
			continue
		}
		rel, rerr := filepath.Rel(evalRoot, evalTarget)
		if rerr == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return evalTarget, nil
		}
	}
	return "", proto.Errf(proto.CodeForbidden, "session file is outside allowed agent session directories")
}

func detectRuntime(runtime, path string) string {
	rt := strings.ToLower(strings.TrimSpace(runtime))
	sl := strings.ToLower(filepath.ToSlash(path))
	switch {
	case rt == "claude" || rt == "claude-code" || strings.Contains(sl, "/.claude/"):
		return "claude"
	case rt == "codex" || strings.Contains(sl, "/.codex/"):
		return "codex"
	case rt == "pi" || strings.Contains(sl, "/.pi/"):
		return "pi"
	default:
		return "claude"
	}
}

// Read incrementally parses any newly appended JSONL lines from sessionPath
// and returns the accumulated SessionBrief and PaneMetrics.
func (e *Engine) Read(home, runtime, sessionPath string) (ReadResult, error) {
	resolved, err := resolveSessionPath(home, sessionPath)
	if err != nil {
		return ReadResult{}, err
	}
	info, err := os.Stat(resolved)
	if err != nil {
		if os.IsNotExist(err) {
			return ReadResult{}, proto.Errf(proto.CodeNotFound, "session file not found")
		}
		return ReadResult{}, proto.Errf(proto.CodeInternal, "stat session file: "+err.Error())
	}
	if info.IsDir() {
		return ReadResult{}, proto.Errf(proto.CodeInvalidArgument, "session_path must be a file")
	}
	if info.Size() > maxFileBytes {
		return ReadResult{}, proto.Errf(proto.CodeInvalidArgument, "session file exceeds 128 MiB limit")
	}

	format := detectRuntime(runtime, resolved)

	e.mu.Lock()
	defer e.mu.Unlock()

	st, exists := e.entries[resolved]
	if exists && st.runtime == format && info.Size() == st.offset && info.ModTime().Equal(st.modTime) {
		return cloneResult(st), nil
	}

	if !exists || st.runtime != format || info.Size() < st.offset {
		// Evict oldest/arbitrary entry if cache is full to bound memory.
		if !exists && len(e.entries) >= e.maxEntries {
			for k := range e.entries {
				delete(e.entries, k)
				break
			}
		}
		st = &fileState{
			path:    resolved,
			runtime: format,
			metrics: PaneMetrics{ToolMix: newToolMix()},
		}
		e.entries[resolved] = st
	}

	if info.Size() == st.offset {
		st.modTime = info.ModTime()
		return cloneResult(st), nil
	}

	f, err := os.Open(resolved)
	if err != nil {
		return ReadResult{}, proto.Errf(proto.CodeInternal, "open session file: "+err.Error())
	}
	defer f.Close()

	if st.offset > 0 {
		if _, err := f.Seek(st.offset, io.SeekStart); err != nil {
			return ReadResult{}, proto.Errf(proto.CodeInternal, "seek session file: "+err.Error())
		}
	}

	st.readCount++
	rd := bufio.NewReaderSize(f, 64<<10)
	for {
		raw, hasNewline, tooLong, rerr := readLineBounded(rd, maxLineBytes)
		if len(raw) == 0 && rerr != nil {
			break
		}
		if tooLong {
			if hasNewline {
				st.offset += int64(len(raw))
				continue
			}
			break
		}
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) == 0 {
			if hasNewline {
				st.offset += int64(len(raw))
			}
			if rerr != nil {
				break
			}
			continue
		}

		var obj map[string]any
		if uerr := json.Unmarshal(trimmed, &obj); uerr != nil {
			if !hasNewline {
				// Partial trailing write at EOF; keep offset before this line.
				break
			}
			// Malformed complete line; skip past newline.
			st.offset += int64(len(raw))
			if rerr != nil {
				break
			}
			continue
		}

		switch format {
		case "claude":
			applyClaudeLine(obj, st)
		case "codex":
			applyCodexLine(obj, st)
		case "pi":
			applyPiLine(obj, st)
		}
		st.offset += int64(len(raw))

		if rerr != nil {
			break
		}
	}

	st.modTime = info.ModTime()
	recomputeCacheHitPct(&st.metrics)
	return cloneResult(st), nil
}

func readLineBounded(rd *bufio.Reader, limit int) (raw []byte, hasNewline bool, tooLong bool, err error) {
	for {
		chunk, rerr := rd.ReadSlice('\n')
		if !tooLong {
			if len(raw)+len(chunk) > limit {
				tooLong = true
				raw = append(raw, chunk...)
			} else {
				raw = append(raw, chunk...)
			}
		} else {
			// Still account for skipped bytes when line terminates with newline.
			raw = append(raw, make([]byte, len(chunk))...)
		}
		if rerr == bufio.ErrBufferFull {
			continue
		}
		hasNL := len(chunk) > 0 && chunk[len(chunk)-1] == '\n'
		return raw, hasNL, tooLong, rerr
	}
}

func recomputeCacheHitPct(m *PaneMetrics) {
	denom := m.InputTokens + m.CacheReadTokens
	if denom <= 0 {
		m.CacheHitPct = 0
		return
	}
	pct := float64(m.CacheReadTokens) / float64(denom) * 100
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	m.CacheHitPct = math.Round(pct*10) / 10
}

// BucketTool classifies a tool name into one of: read, edit, bash, search, mcp, other.
func BucketTool(name string) string {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "" {
		return "other"
	}
	if strings.HasPrefix(n, "mcp__") || strings.HasPrefix(n, "mcp_") || strings.HasPrefix(n, "mcp.") || strings.Contains(n, "mcp:") || n == "mcp" {
		return "mcp"
	}
	switch n {
	case "read", "read_file", "view_file", "cat", "ls", "list_dir", "list_directory",
		"view_file_outline", "view_code_item", "stat", "file_read", "open_file":
		return "read"
	case "edit", "write", "write_file", "edit_file", "multiedit", "multi_edit",
		"notebookedit", "notebook_edit", "apply_patch", "str_replace", "str_replace_editor",
		"replace_file_content", "multi_replace_file_content", "write_to_file",
		"patch", "file_change", "create_file", "delete_file":
		return "edit"
	case "bash", "shell", "exec", "exec_command", "run_command", "terminal",
		"shell_command", "command", "sh", "zsh":
		return "bash"
	case "grep", "glob", "find", "find_by_name", "grep_search", "ripgrep", "rg",
		"search", "websearch", "web_search", "search_web", "webfetch", "web_fetch",
		"codebase_search", "file_search", "list_files":
		return "search"
	default:
		return "other"
	}
}

func collapseWS(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func truncateRunes(s string, max int) string {
	s = collapseWS(s)
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	if max == 1 {
		return "…"
	}
	var b strings.Builder
	b.Grow(max)
	count := 0
	for _, r := range s {
		if count >= max-1 {
			break
		}
		b.WriteRune(r)
		count++
	}
	b.WriteRune('…')
	return b.String()
}

func recordUserTurn(st *fileState, text string) {
	txt := collapseWS(text)
	if txt == "" {
		return
	}
	st.metrics.Turns++
	if st.brief.SessionTitle == "" {
		firstLine := strings.SplitN(strings.TrimSpace(text), "\n", 2)[0]
		st.brief.SessionTitle = truncateRunes(firstLine, maxTitleRunes)
	}
	st.brief.TaskBrief = truncateRunes(txt, maxTaskBriefRunes)
}

func recordToolCall(st *fileState, name string, args any) {
	bucket := BucketTool(name)
	st.metrics.ToolMix[bucket]++

	label := strings.TrimSpace(name)
	if label == "" {
		label = bucket
	}
	target := extractActionTarget(args)
	action := label
	if target != "" {
		action = label + ": " + target
	}
	action = truncateRunes(action, maxActionRunes)
	st.brief.RecentActions = append(st.brief.RecentActions, action)
	if len(st.brief.RecentActions) > maxRecentActions {
		st.brief.RecentActions = st.brief.RecentActions[len(st.brief.RecentActions)-maxRecentActions:]
	}
}

func extractActionTarget(args any) string {
	if args == nil {
		return ""
	}
	if s, ok := args.(string); ok {
		s = strings.TrimSpace(s)
		if strings.HasPrefix(s, "{") {
			var m map[string]any
			if json.Unmarshal([]byte(s), &m) == nil {
				return extractActionTarget(m)
			}
		}
		return collapseWS(s)
	}
	m := asMap(args)
	if m == nil {
		return ""
	}
	for _, key := range []string{"file_path", "path", "command", "cmd", "pattern", "query", "url"} {
		if v := strings.TrimSpace(strOf(m[key])); v != "" {
			return collapseWS(v)
		}
	}
	return ""
}

func addUsage(st *fileState, v any, openAIStyle bool) {
	m := asMap(v)
	if m == nil {
		return
	}
	in := firstInt64(m, "input_tokens", "input")
	out := firstInt64(m, "output_tokens", "output")
	cacheRead := firstInt64(m, "cache_read_input_tokens", "cache_read_tokens", "cacheRead")
	cachedOpenAI := firstInt64(m, "cached_input_tokens", "cached_tokens")
	if cachedOpenAI == 0 {
		if details := asMap(m["input_tokens_details"]); details != nil {
			cachedOpenAI = firstInt64(details, "cached_tokens")
		}
	}

	if cacheRead == 0 && cachedOpenAI > 0 {
		cacheRead = cachedOpenAI
		if openAIStyle && in >= cachedOpenAI {
			in -= cachedOpenAI
		}
	}

	if in > 0 {
		st.metrics.InputTokens += in
	}
	if out > 0 {
		st.metrics.OutputTokens += out
	}
	if cacheRead > 0 {
		st.metrics.CacheReadTokens += cacheRead
	}
}

func applyClaudeLine(obj map[string]any, st *fileState) {
	typ := strOf(obj["type"])
	if typ == "summary" {
		if sum := strings.TrimSpace(strOf(obj["summary"])); sum != "" {
			st.brief.SessionTitle = truncateRunes(sum, maxTitleRunes)
		}
		return
	}
	msg := asMap(obj["message"])
	if msg == nil {
		return
	}
	switch typ {
	case "user":
		if s, ok := msg["content"].(string); ok {
			recordUserTurn(st, s)
			return
		}
		var parts []string
		for _, raw := range asSlice(msg["content"]) {
			blk := asMap(raw)
			if blk == nil {
				continue
			}
			if strOf(blk["type"]) == "text" {
				if txt := strings.TrimSpace(strOf(blk["text"])); txt != "" {
					parts = append(parts, txt)
				}
			}
		}
		if len(parts) > 0 {
			recordUserTurn(st, strings.Join(parts, " "))
		}
	case "assistant":
		addUsage(st, msg["usage"], false)
		for _, raw := range asSlice(msg["content"]) {
			blk := asMap(raw)
			if blk == nil {
				continue
			}
			if strOf(blk["type"]) == "tool_use" {
				recordToolCall(st, strOf(blk["name"]), blk["input"])
			}
		}
	}
}

func applyPiLine(obj map[string]any, st *fileState) {
	typ := strOf(obj["type"])
	switch typ {
	case "session":
		if title := firstString(obj, "title", "name"); title != "" {
			st.brief.SessionTitle = truncateRunes(title, maxTitleRunes)
		}
	case "message":
		msg := asMap(obj["message"])
		if msg == nil {
			return
		}
		switch strOf(msg["role"]) {
		case "user":
			recordUserTurn(st, extractTextBlocks(msg["content"]))
		case "assistant":
			addUsage(st, msg["usage"], false)
			for _, raw := range asSlice(msg["content"]) {
				blk := asMap(raw)
				if blk == nil {
					continue
				}
				bt := strOf(blk["type"])
				if bt == "toolCall" || bt == "tool_use" {
					args := blk["arguments"]
					if args == nil {
						args = blk["input"]
					}
					recordToolCall(st, strOf(blk["name"]), args)
				}
			}
		}
	}
}

func applyCodexLine(obj map[string]any, st *fileState) {
	typ := strOf(obj["type"])
	payload := asMap(obj["payload"])
	if payload == nil {
		return
	}
	switch typ {
	case "session_meta":
		if title := firstString(payload, "title", "name"); title != "" {
			st.brief.SessionTitle = truncateRunes(title, maxTitleRunes)
		}
	case "event_msg":
		switch strOf(payload["type"]) {
		case "user_message":
			txt := firstString(payload, "message", "text")
			recordUserTurn(st, txt)
		case "token_count":
			if info := asMap(payload["info"]); info != nil {
				if last := info["last_token_usage"]; last != nil {
					addUsage(st, last, true)
					return
				}
			}
			if u := payload["usage"]; u != nil {
				addUsage(st, u, true)
			}
		case "item_completed":
			item := asMap(payload["item"])
			if item == nil {
				return
			}
			switch strOf(item["type"]) {
			case "UserMessage":
				txt := strings.TrimSpace(extractTextBlocks(item["content"]))
				if txt == "" {
					txt = strings.TrimSpace(strOf(item["text"]))
				}
				recordUserTurn(st, txt)
			case "FileChange":
				recordToolCall(st, "file_change", map[string]any{"path": strOf(item["path"])})
			}
		}
	case "response_item":
		switch strOf(payload["type"]) {
		case "message":
			if strOf(payload["role"]) == "user" {
				recordUserTurn(st, extractTextBlocks(payload["content"]))
			}
			if u := payload["usage"]; u != nil {
				addUsage(st, u, true)
			}
		case "custom_tool_call", "function_call":
			args := payload["input"]
			if args == nil {
				args = payload["arguments"]
			}
			recordToolCall(st, strOf(payload["name"]), args)
		}
	}
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return nil
}

func asSlice(v any) []any {
	if s, ok := v.([]any); ok {
		return s
	}
	return nil
}

func strOf(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func firstString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s := strings.TrimSpace(strOf(m[k])); s != "" {
			return s
		}
	}
	return ""
}

func int64Of(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	}
	return 0
}

func firstInt64(m map[string]any, keys ...string) int64 {
	for _, k := range keys {
		if n := int64Of(m[k]); n > 0 {
			return n
		}
	}
	return 0
}

func extractTextBlocks(content any) string {
	if s, ok := content.(string); ok {
		return s
	}
	var parts []string
	for _, raw := range asSlice(content) {
		blk := asMap(raw)
		if blk == nil {
			continue
		}
		t := strOf(blk["type"])
		if t == "text" || t == "input_text" || t == "output_text" || t == "" {
			if txt := strOf(blk["text"]); txt != "" {
				parts = append(parts, txt)
			}
		}
	}
	return strings.Join(parts, "\n")
}
