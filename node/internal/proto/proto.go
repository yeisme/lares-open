// Package proto defines the lares.node.v1 wire types.
package proto

import "encoding/json"

const Protocol = "lares.node.v1"

// MaxFrame is the maximum size of one NDJSON frame.
const MaxFrame = 4 << 20

// Error codes.
const (
	CodeHerdrUnavailable  = "herdr_unavailable"
	CodeNotFound          = "not_found"
	CodeInvalidArgument   = "invalid_argument"
	CodeUnsupported       = "unsupported"
	CodeBusy              = "busy"
	CodeInternal          = "internal"
	CodeSensitiveBlocked  = "sensitive_blocked"
	CodeForbidden         = "forbidden"
	CodeConnectionRefused = "connection_refused"
	CodeScreenChanged     = "screen_changed"
	CodeUnsafeText        = "unsafe_text"
)

// Error is a protocol error carried in a response.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func Errf(code, msg string) *Error { return &Error{Code: code, Message: msg} }

// Request is Hub -> Node.
type Request struct {
	T      string          `json:"t"`
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

// Response is Node -> Hub.
type Response struct {
	T      string          `json:"t"`
	ID     json.RawMessage `json:"id"`
	Result any             `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

// Event is Node -> Hub, no id.
type Event struct {
	T     string `json:"t"`
	Event string `json:"event"`
	Data  any    `json:"data"`
}

type HerdrInfo struct {
	Available bool   `json:"available"`
	Version   string `json:"version,omitempty"`
	Protocol  int    `json:"protocol,omitempty"`
	Socket    string `json:"socket,omitempty"`
}

type Runtime struct {
	Kind    string `json:"kind"`
	Path    string `json:"path"`
	Version string `json:"version,omitempty"`
}

type Hello struct {
	Protocol     string    `json:"protocol"`
	NodeVersion  string    `json:"node_version"`
	MachineID    string    `json:"machine_id"`
	Hostname     string    `json:"hostname"`
	OS           string    `json:"os"`
	Arch         string    `json:"arch"`
	KindHint     string    `json:"kind_hint"`
	Executor     string    `json:"executor"`
	Herdr        HerdrInfo `json:"herdr"`
	Runtimes     []Runtime `json:"runtimes"`
	Capabilities []string  `json:"capabilities"`
}

type Sample struct {
	At      string   `json:"at"`
	CPUPct  float64  `json:"cpu_pct"`
	MemPct  float64  `json:"mem_pct"`
	Load1   float64  `json:"load1"`
	NCPU    int      `json:"ncpu"`
	DiskPct *float64 `json:"disk_pct,omitempty"`
	UptimeS int64    `json:"uptime_s"`
}

type NodeAgent struct {
	TerminalID     string `json:"terminal_id"`
	PaneID         string `json:"pane_id,omitempty"`
	WorkspaceID    string `json:"workspace_id,omitempty"`
	Name           string `json:"name,omitempty"`
	Agent          string `json:"agent"`
	Status         string `json:"status"`
	Cwd            string `json:"cwd,omitempty"`
	Title          string `json:"title,omitempty"`
	SessionPath    string `json:"session_path,omitempty"`
	SessionKind    string `json:"session_kind,omitempty"`
	PtyPassthrough bool   `json:"pty_passthrough,omitempty"`
	StateChangeSeq uint64 `json:"state_change_seq,omitempty"`
	CompletionSeq  uint64 `json:"completion_seq,omitempty"`
	Revision       uint64 `json:"revision,omitempty"`
	StateSince     string `json:"state_since,omitempty"`
	OutputAt       string `json:"output_at,omitempty"`
	UpdatedAt      string `json:"updated_at"`
}

type TranscriptUsage struct {
	InputTokens  int64 `json:"input_tokens,omitempty"`
	OutputTokens int64 `json:"output_tokens,omitempty"`
	TotalTokens  int64 `json:"total_tokens,omitempty"`
}

type TranscriptItem struct {
	ID         string           `json:"id"`
	Seq        int              `json:"seq"`
	Timestamp  string           `json:"timestamp,omitempty"`
	Kind       string           `json:"kind"` // "user" | "assistant" | "thinking" | "tool_call" | "tool_result" | "meta"
	Role       string           `json:"role,omitempty"`
	Text       string           `json:"text,omitempty"`
	Model      string           `json:"model,omitempty"`
	ToolName   string           `json:"tool_name,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
	Arguments  string           `json:"arguments,omitempty"`
	IsError    bool             `json:"is_error,omitempty"`
	DurationMs int64            `json:"duration_ms,omitempty"`
	DiffPath   string           `json:"diff_path,omitempty"`
	DiffText   string           `json:"diff_text,omitempty"`
	Usage      *TranscriptUsage `json:"usage,omitempty"`
}

type TranscriptReadResult struct {
	Runtime   string           `json:"runtime"`
	SessionID string           `json:"session_id,omitempty"`
	Model     string           `json:"model,omitempty"`
	Items     []TranscriptItem `json:"items"`
	Cursor    int64            `json:"cursor"`
	Truncated bool             `json:"truncated,omitempty"`
}

type QuotaWindow struct {
	Kind     string   `json:"kind"`
	UsedPct  *float64 `json:"used_pct,omitempty"`
	ResetsAt string   `json:"resets_at,omitempty"`
	Source   string   `json:"source"`
}

type QuotaAccount struct {
	Provider     string        `json:"provider"`
	AccountLabel string        `json:"account_label"`
	Windows      []QuotaWindow `json:"windows"`
}

type FsRoot struct {
	Root     string `json:"root"`
	Label    string `json:"label"`
	Kind     string `json:"kind"` // "thread" | "repo" | "home"
	ReadOnly bool   `json:"read_only"`
}

type FsEntry struct {
	Name      string `json:"name"`
	RelPath   string `json:"rel_path"`
	Kind      string `json:"kind"` // "dir" | "file" | "symlink"
	SizeBytes int64  `json:"size_bytes,omitempty"`
	Mtime     string `json:"mtime,omitempty"`
	GitStatus string `json:"git_status,omitempty"`
	Sensitive bool   `json:"sensitive,omitempty"`
}

type FsReadResult struct {
	Root      string `json:"root"`
	RelPath   string `json:"rel_path"`
	AbsPath   string `json:"abs_path"`
	Encoding  string `json:"encoding"` // "utf8" | "base64" | "binary"
	Binary    bool   `json:"binary"`
	Mime      string `json:"mime"`
	Content   string `json:"content"`
	SizeBytes int64  `json:"size_bytes"`
	LineCount int    `json:"line_count,omitempty"`
	Truncated bool   `json:"truncated"`
	SHA256    string `json:"sha256,omitempty"`
}

type GitDiffFile struct {
	Path      string `json:"path"`
	Status    string `json:"status"` // "M" | "A" | "D" | "R" | "?"
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Binary    bool   `json:"binary,omitempty"`
}

type GitDiffResult struct {
	Cwd       string        `json:"cwd"`
	Branch    string        `json:"branch"`
	Staged    bool          `json:"staged"`
	Files     []GitDiffFile `json:"files"`
	Patch     string        `json:"patch"`
	Truncated bool          `json:"truncated"`
}

type ListeningPort struct {
	Port         int    `json:"port"`
	BindAddr     string `json:"bind_addr"`
	PID          int    `json:"pid,omitempty"`
	ProcessName  string `json:"process_name,omitempty"`
	Cwd          string `json:"cwd,omitempty"`
	ProtocolHint string `json:"protocol_hint"` // "http" | "postgres" | "redis" | "mysql" | "tcp"
}

// Observability states.
const (
	ObsConnected    = "connected"
	ObsDisconnected = "observability_disconnected"
)
