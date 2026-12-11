// Package sessionlog reads agent JSONL session logs (Pi / Claude Code / Codex)
// strictly inside allowlisted directories under $HOME and normalizes them into
// proto.TranscriptItem records for structured Chat rendering.
package sessionlog

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"lares/node/internal/proto"
)

const (
	DefaultLimit = 120
	MaxLimit     = 400
	maxFieldLen  = 16 << 10
	maxLineBytes = 4 << 20
)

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

func resolveAllowedFile(home, runtime, value, kind string) (string, error) {
	if value == "" || strings.ContainsRune(value, 0) {
		return "", proto.Errf(proto.CodeInvalidArgument, "session_path required")
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	if isSensitive(value) {
		return "", proto.Errf(proto.CodeSensitiveBlocked, "sensitive path blocked")
	}

	var candidate string
	if kind == "id" || (!filepath.IsAbs(value) && !strings.HasPrefix(value, "~/") && !strings.ContainsRune(value, filepath.Separator)) {
		if strings.Contains(value, "..") || strings.ContainsAny(value, `/\`) {
			return "", proto.Errf(proto.CodeInvalidArgument, "invalid session id")
		}
		found, err := findBySessionID(home, runtime, value)
		if err != nil {
			return "", err
		}
		candidate = found
	} else {
		candidate = value
		if strings.HasPrefix(candidate, "~/") {
			candidate = filepath.Join(home, strings.TrimPrefix(candidate, "~/"))
		}
	}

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
	if isSensitive(evalTarget) {
		return "", proto.Errf(proto.CodeSensitiveBlocked, "sensitive path blocked")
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

func findBySessionID(home, runtime, id string) (string, error) {
	var dirs []string
	switch strings.ToLower(runtime) {
	case "codex":
		dirs = []string{filepath.Join(home, ".codex", "sessions")}
	case "claude", "claude-code":
		dirs = []string{filepath.Join(home, ".claude", "projects")}
	case "pi":
		dirs = []string{filepath.Join(home, ".pi", "agent", "sessions")}
	default:
		dirs = allowedRoots(home)
	}
	suffix := id + ".jsonl"
	for _, root := range dirs {
		var match string
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if strings.HasSuffix(d.Name(), suffix) {
				match = p
				return fs.SkipAll
			}
			return nil
		})
		if match != "" {
			return match, nil
		}
	}
	return "", proto.Errf(proto.CodeNotFound, "session file for id not found")
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "\n…[truncated]"
}

func detectFormat(runtime, path string) string {
	rt := strings.ToLower(runtime)
	sl := strings.ToLower(filepath.ToSlash(path))
	switch {
	case rt == "pi" || strings.Contains(sl, "/.pi/"):
		return "pi"
	case rt == "claude" || rt == "claude-code" || strings.Contains(sl, "/.claude/"):
		return "claude"
	case rt == "codex" || strings.Contains(sl, "/.codex/"):
		return "codex"
	default:
		return "pi"
	}
}

// Read parses the latest normalized transcript items from an allowlisted agent JSONL file.
func Read(home, runtime, sessionPath, sessionKind string, limit int) (proto.TranscriptReadResult, error) {
	if limit <= 0 {
		limit = DefaultLimit
	}
	if limit > MaxLimit {
		limit = MaxLimit
	}
	resolved, err := resolveAllowedFile(home, runtime, sessionPath, sessionKind)
	if err != nil {
		return proto.TranscriptReadResult{}, err
	}
	st, err := os.Stat(resolved)
	if err != nil {
		return proto.TranscriptReadResult{}, proto.Errf(proto.CodeNotFound, "session file unavailable")
	}
	f, err := os.Open(resolved)
	if err != nil {
		return proto.TranscriptReadResult{}, proto.Errf(proto.CodeInternal, "open session file: "+err.Error())
	}
	defer f.Close()

	format := detectFormat(runtime, resolved)
	res := proto.TranscriptReadResult{
		Runtime: format,
		Cursor:  st.Size(),
		Items:   []proto.TranscriptItem{},
	}

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), maxLineBytes)
	seq := 0
	emit := func(it proto.TranscriptItem) {
		seq++
		it.Seq = seq
		if it.ID == "" {
			it.ID = fmt.Sprintf("tr_%d", seq)
		}
		it.Text = truncate(it.Text, maxFieldLen)
		it.Arguments = truncate(it.Arguments, maxFieldLen)
		it.DiffText = truncate(it.DiffText, maxFieldLen)
		res.Items = append(res.Items, it)
	}

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var obj map[string]any
		if json.Unmarshal([]byte(line), &obj) != nil {
			continue
		}
		switch format {
		case "pi":
			parsePiLine(obj, &res, emit)
		case "claude":
			parseClaudeLine(obj, &res, emit)
		case "codex":
			parseCodexLine(obj, &res, emit)
		}
	}

	if len(res.Items) > limit {
		res.Items = res.Items[len(res.Items)-limit:]
		res.Truncated = true
	}
	return res, nil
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

func compactJSON(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return string(b)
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

func parseUsage(v any) *proto.TranscriptUsage {
	m := asMap(v)
	if m == nil {
		return nil
	}
	in := int64Of(m["input"])
	if in == 0 {
		in = int64Of(m["input_tokens"])
	}
	out := int64Of(m["output"])
	if out == 0 {
		out = int64Of(m["output_tokens"])
	}
	tot := int64Of(m["totalTokens"])
	if tot == 0 {
		tot = int64Of(m["total_tokens"])
	}
	if tot == 0 && (in > 0 || out > 0) {
		tot = in + out
	}
	if in == 0 && out == 0 && tot == 0 {
		return nil
	}
	return &proto.TranscriptUsage{InputTokens: in, OutputTokens: out, TotalTokens: tot}
}

func parsePiLine(obj map[string]any, res *proto.TranscriptReadResult, emit func(proto.TranscriptItem)) {
	typ := strOf(obj["type"])
	ts := strOf(obj["timestamp"])
	id := strOf(obj["id"])
	switch typ {
	case "session":
		if sid := strOf(obj["id"]); sid != "" {
			res.SessionID = sid
		}
	case "model_change":
		if m := strOf(obj["modelId"]); m != "" {
			res.Model = m
		}
	case "message":
		msg := asMap(obj["message"])
		if msg == nil {
			return
		}
		role := strOf(msg["role"])
		switch role {
		case "user":
			txt := strings.TrimSpace(extractTextBlocks(msg["content"]))
			if txt != "" {
				emit(proto.TranscriptItem{ID: id, Timestamp: ts, Kind: "user", Role: "user", Text: txt})
			}
		case "assistant":
			model := strOf(msg["model"])
			if model != "" {
				res.Model = model
			}
			usage := parseUsage(msg["usage"])
			dur := int64Of(msg["durationMs"])
			attachedUsage := false
			for idx, raw := range asSlice(msg["content"]) {
				blk := asMap(raw)
				if blk == nil {
					continue
				}
				btype := strOf(blk["type"])
				itemID := fmt.Sprintf("%s_%d", id, idx)
				switch btype {
				case "thinking":
					txt := strings.TrimSpace(strOf(blk["thinking"]))
					if txt == "" {
						txt = strings.TrimSpace(strOf(blk["text"]))
					}
					if txt != "" {
						emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "thinking", Role: "assistant", Text: txt, Model: model})
					}
				case "text":
					txt := strings.TrimSpace(strOf(blk["text"]))
					if txt != "" {
						it := proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "assistant", Role: "assistant", Text: txt, Model: model, DurationMs: dur}
						if !attachedUsage && usage != nil {
							it.Usage = usage
							attachedUsage = true
						}
						emit(it)
					}
				case "toolCall":
					args := asMap(blk["arguments"])
					diffPath := strOf(args["path"])
					if diffPath == "" {
						diffPath = strOf(args["file_path"])
					}
					emit(proto.TranscriptItem{
						ID:         itemID,
						Timestamp:  ts,
						Kind:       "tool_call",
						Role:       "assistant",
						ToolName:   strOf(blk["name"]),
						ToolCallID: strOf(blk["id"]),
						Arguments:  compactJSON(blk["arguments"]),
						DiffPath:   diffPath,
						Model:      model,
					})
				}
			}
		case "toolResult":
			txt := strings.TrimSpace(extractTextBlocks(msg["content"]))
			details := asMap(msg["details"])
			diffText := ""
			diffPath := ""
			if details != nil {
				diffText = strOf(details["diff"])
				if diffText == "" {
					diffText = strOf(details["patch"])
				}
				diffPath = strOf(details["path"])
			}
			isErr, _ := msg["isError"].(bool)
			emit(proto.TranscriptItem{
				ID:         id,
				Timestamp:  ts,
				Kind:       "tool_result",
				Role:       "tool",
				Text:       txt,
				ToolName:   strOf(msg["toolName"]),
				ToolCallID: strOf(msg["toolCallId"]),
				IsError:    isErr,
				DurationMs: int64Of(msg["durationMs"]),
				DiffPath:   diffPath,
				DiffText:   diffText,
			})
		}
	}
}

func buildEditDiff(oldStr, newStr string) string {
	if oldStr == "" && newStr == "" {
		return ""
	}
	var b strings.Builder
	for _, l := range strings.Split(oldStr, "\n") {
		b.WriteString("- ")
		b.WriteString(l)
		b.WriteByte('\n')
	}
	for _, l := range strings.Split(newStr, "\n") {
		b.WriteString("+ ")
		b.WriteString(l)
		b.WriteByte('\n')
	}
	return strings.TrimRight(b.String(), "\n")
}

func parseClaudeLine(obj map[string]any, res *proto.TranscriptReadResult, emit func(proto.TranscriptItem)) {
	typ := strOf(obj["type"])
	ts := strOf(obj["timestamp"])
	id := strOf(obj["uuid"])
	if sid := strOf(obj["sessionId"]); sid != "" && res.SessionID == "" {
		res.SessionID = sid
	}
	msg := asMap(obj["message"])
	if msg == nil {
		return
	}
	switch typ {
	case "user":
		if s, ok := msg["content"].(string); ok {
			if txt := strings.TrimSpace(s); txt != "" {
				emit(proto.TranscriptItem{ID: id, Timestamp: ts, Kind: "user", Role: "user", Text: txt})
			}
			return
		}
		for idx, raw := range asSlice(msg["content"]) {
			blk := asMap(raw)
			if blk == nil {
				continue
			}
			btype := strOf(blk["type"])
			itemID := fmt.Sprintf("%s_%d", id, idx)
			if btype == "tool_result" {
				isErr, _ := blk["is_error"].(bool)
				emit(proto.TranscriptItem{
					ID:         itemID,
					Timestamp:  ts,
					Kind:       "tool_result",
					Role:       "tool",
					Text:       strings.TrimSpace(extractTextBlocks(blk["content"])),
					ToolCallID: strOf(blk["tool_use_id"]),
					IsError:    isErr,
				})
			} else if btype == "text" {
				if txt := strings.TrimSpace(strOf(blk["text"])); txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "user", Role: "user", Text: txt})
				}
			}
		}
	case "assistant":
		model := strOf(msg["model"])
		if model != "" {
			res.Model = model
		}
		usage := parseUsage(msg["usage"])
		attachedUsage := false
		for idx, raw := range asSlice(msg["content"]) {
			blk := asMap(raw)
			if blk == nil {
				continue
			}
			btype := strOf(blk["type"])
			itemID := fmt.Sprintf("%s_%d", id, idx)
			switch btype {
			case "thinking":
				if txt := strings.TrimSpace(strOf(blk["thinking"])); txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "thinking", Role: "assistant", Text: txt, Model: model})
				}
			case "text":
				if txt := strings.TrimSpace(strOf(blk["text"])); txt != "" {
					it := proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "assistant", Role: "assistant", Text: txt, Model: model}
					if !attachedUsage && usage != nil {
						it.Usage = usage
						attachedUsage = true
					}
					emit(it)
				}
			case "tool_use":
				name := strOf(blk["name"])
				input := asMap(blk["input"])
				diffPath := strOf(input["file_path"])
				if diffPath == "" {
					diffPath = strOf(input["path"])
				}
				diffText := ""
				if strings.EqualFold(name, "edit") && input != nil {
					diffText = buildEditDiff(strOf(input["old_string"]), strOf(input["new_string"]))
				}
				emit(proto.TranscriptItem{
					ID:         itemID,
					Timestamp:  ts,
					Kind:       "tool_call",
					Role:       "assistant",
					ToolName:   name,
					ToolCallID: strOf(blk["id"]),
					Arguments:  compactJSON(blk["input"]),
					DiffPath:   diffPath,
					DiffText:   diffText,
					Model:      model,
				})
			}
		}
	}
}

func parseCodexLine(obj map[string]any, res *proto.TranscriptReadResult, emit func(proto.TranscriptItem)) {
	typ := strOf(obj["type"])
	ts := strOf(obj["timestamp"])
	payload := asMap(obj["payload"])
	if payload == nil {
		return
	}
	switch typ {
	case "session_meta":
		if sid := strOf(payload["session_id"]); sid != "" {
			res.SessionID = sid
		}
	case "event_msg":
		pt := strOf(payload["type"])
		switch pt {
		case "thread_settings_applied":
			if tsObj := asMap(payload["thread_settings"]); tsObj != nil {
				if m := strOf(tsObj["model"]); m != "" {
					res.Model = m
				}
			}
		case "item_completed":
			item := asMap(payload["item"])
			if item == nil {
				return
			}
			itType := strOf(item["type"])
			itemID := strOf(item["id"])
			switch itType {
			case "UserMessage":
				txt := strings.TrimSpace(extractTextBlocks(item["content"]))
				if txt == "" {
					txt = strings.TrimSpace(strOf(item["text"]))
				}
				if txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "user", Role: "user", Text: txt})
				}
			case "AgentMessage":
				txt := strings.TrimSpace(extractTextBlocks(item["content"]))
				if txt == "" {
					txt = strings.TrimSpace(strOf(item["text"]))
				}
				if txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "assistant", Role: "assistant", Text: txt, Model: res.Model})
				}
			case "Reasoning":
				txt := strings.TrimSpace(extractTextBlocks(item["summary"]))
				if txt == "" {
					txt = strings.TrimSpace(strOf(item["text"]))
				}
				if txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "thinking", Role: "assistant", Text: txt, Model: res.Model})
				}
			case "FileChange":
				emit(proto.TranscriptItem{
					ID:        itemID,
					Timestamp: ts,
					Kind:      "tool_result",
					Role:      "tool",
					ToolName:  "file_change",
					DiffPath:  strOf(item["path"]),
					DiffText:  strOf(item["diff"]),
					Text:      strOf(item["summary"]),
				})
			}
		}
	case "response_item":
		pt := strOf(payload["type"])
		itemID := strOf(payload["id"])
		switch pt {
		case "message":
			role := strOf(payload["role"])
			if role == "assistant" {
				if txt := strings.TrimSpace(extractTextBlocks(payload["content"])); txt != "" {
					emit(proto.TranscriptItem{ID: itemID, Timestamp: ts, Kind: "assistant", Role: "assistant", Text: txt, Model: res.Model})
				}
			}
		case "custom_tool_call", "function_call":
			args := payload["input"]
			if args == nil {
				args = payload["arguments"]
			}
			emit(proto.TranscriptItem{
				ID:         itemID,
				Timestamp:  ts,
				Kind:       "tool_call",
				Role:       "assistant",
				ToolName:   strOf(payload["name"]),
				ToolCallID: strOf(payload["call_id"]),
				Arguments:  compactJSON(args),
				Model:      res.Model,
			})
		case "custom_tool_call_output", "function_call_output":
			emit(proto.TranscriptItem{
				ID:         itemID,
				Timestamp:  ts,
				Kind:       "tool_result",
				Role:       "tool",
				ToolCallID: strOf(payload["call_id"]),
				Text:       strings.TrimSpace(extractTextBlocks(payload["output"])),
			})
		}
	}
}
