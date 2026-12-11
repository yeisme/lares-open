// Package herdr implements executor.Executor against a local herdr server
// (newline-delimited JSON over a unix socket, one request per connection).
package herdr

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"lares/node/internal/executor"
	"lares/node/internal/proto"
)

// SocketPath resolves the herdr socket: HERDR_SOCKET, else ~/.config/herdr/herdr.sock.
func SocketPath() string {
	if s := os.Getenv("HERDR_SOCKET"); s != "" {
		return s
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".config", "herdr", "herdr.sock")
}

type Executor struct {
	Logf        func(string, ...any)
	Socket      string
	CallTimeout time.Duration
	seq         atomic.Uint64
	paneLockMu  sync.Mutex
	paneLocks   map[string]*sync.Mutex
}

func (e *Executor) lockPane(paneID string) func() {
	e.paneLockMu.Lock()
	if e.paneLocks == nil {
		e.paneLocks = map[string]*sync.Mutex{}
	}
	mu, ok := e.paneLocks[paneID]
	if !ok {
		mu = &sync.Mutex{}
		e.paneLocks[paneID] = mu
	}
	e.paneLockMu.Unlock()
	mu.Lock()
	return mu.Unlock
}

func New(socket string) *Executor {
	if socket == "" {
		socket = SocketPath()
	}
	return &Executor{Socket: socket, CallTimeout: 8 * time.Second}
}

func (e *Executor) Name() string { return "herdr" }

type rpcResp struct {
	ID     string          `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (e *Executor) dial(ctx context.Context) (net.Conn, error) {
	d := net.Dialer{Timeout: 3 * time.Second}
	c, err := d.DialContext(ctx, "unix", e.Socket)
	if err != nil {
		return nil, proto.Errf(proto.CodeHerdrUnavailable, err.Error())
	}
	return c, nil
}

func mapErr(code, msg string) *proto.Error {
	switch {
	case strings.Contains(code, "not_found"), code == "not_found":
		return proto.Errf(proto.CodeNotFound, msg)
	case strings.Contains(code, "invalid"):
		return proto.Errf(proto.CodeInvalidArgument, msg)
	}
	return proto.Errf(proto.CodeInternal, code+": "+msg)
}

// call performs one request on a fresh connection and decodes result into out.
func (e *Executor) call(ctx context.Context, method string, params any, out any) error {
	c, err := e.dial(ctx)
	if err != nil {
		return err
	}
	defer c.Close()
	deadline := time.Now().Add(e.CallTimeout)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = c.SetDeadline(deadline)
	if params == nil {
		params = map[string]any{}
	}
	id := fmt.Sprintf("lares-%d", e.seq.Add(1))
	b, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if _, err := c.Write(append(b, '\n')); err != nil {
		return proto.Errf(proto.CodeHerdrUnavailable, err.Error())
	}
	rd := bufio.NewReaderSize(c, 64<<10)
	for {
		line, err := rd.ReadBytes('\n')
		if err != nil {
			return proto.Errf(proto.CodeHerdrUnavailable, "read: "+err.Error())
		}
		var r rpcResp
		if json.Unmarshal(line, &r) != nil || r.ID != id {
			continue
		}
		if r.Error != nil {
			return mapErr(r.Error.Code, r.Error.Message)
		}
		if out != nil {
			if err := json.Unmarshal(r.Result, out); err != nil {
				return proto.Errf(proto.CodeInternal, "decode "+method+": "+err.Error())
			}
		}
		return nil
	}
}

// MirrorCall exposes only the workspace operations used by local ACP transcript tabs.
func (e *Executor) MirrorCall(ctx context.Context, method string, params json.RawMessage) (json.RawMessage, error) {
	switch method {
	case "workspace.list", "workspace.create", "pane.list", "tab.list", "tab.create", "tab.close", "tab.rename", "pane.send_input":
		var result json.RawMessage
		err := e.call(ctx, method, params, &result)
		return result, err
	default:
		return nil, proto.Errf(proto.CodeUnsupported, "unsupported ACP mirror operation")
	}
}

type sessionRef struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type agentInfo struct {
	TerminalID     string      `json:"terminal_id"`
	PaneID         string      `json:"pane_id"`
	WorkspaceID    string      `json:"workspace_id"`
	Name           string      `json:"name"`
	Agent          *string     `json:"agent"`
	Status         string      `json:"agent_status"`
	Cwd            string      `json:"cwd"`
	Title          string      `json:"title"`
	TerminalTitle  string      `json:"terminal_title_stripped"`
	TerminalTitle2 string      `json:"terminal_title"`
	Session        *sessionRef `json:"agent_session"`
	Seq            uint64      `json:"state_change_seq"`
	CompletionSeq  uint64      `json:"completion_seq"`
	Revision       uint64      `json:"revision"`
}

func (a agentInfo) toNode(now string) proto.NodeAgent {
	st := a.Status
	switch st {
	case "idle", "working", "blocked", "done", "unknown":
	default:
		st = "unknown"
	}
	title := a.Title
	if title == "" {
		title = a.TerminalTitle
	}
	if title == "" {
		title = a.TerminalTitle2
	}
	rev := a.Revision
	if rev == 0 {
		rev = a.Seq
	}
	n := proto.NodeAgent{
		TerminalID: a.TerminalID, PaneID: a.PaneID, WorkspaceID: a.WorkspaceID,
		Name: a.Name, Status: st, Cwd: a.Cwd, Title: title,
		StateChangeSeq: a.Seq, CompletionSeq: a.CompletionSeq, Revision: rev, UpdatedAt: now,
	}
	if a.Agent != nil {
		n.Agent = *a.Agent
	}
	if a.Session != nil {
		n.SessionPath = a.Session.Value
		n.SessionKind = a.Session.Kind
	}
	return n
}

func (e *Executor) Info(ctx context.Context) proto.HerdrInfo {
	var pong struct {
		Version  string `json:"version"`
		Protocol int    `json:"protocol"`
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := e.call(cctx, "ping", nil, &pong); err != nil {
		return proto.HerdrInfo{Available: false, Socket: e.Socket}
	}
	return proto.HerdrInfo{Available: true, Version: pong.Version, Protocol: pong.Protocol, Socket: e.Socket}
}

func (e *Executor) rawAgents(ctx context.Context) ([]agentInfo, error) {
	var r struct {
		Agents []agentInfo `json:"agents"`
	}
	if err := e.call(ctx, "agent.list", nil, &r); err != nil {
		return nil, err
	}
	return r.Agents, nil
}

func (e *Executor) List(ctx context.Context) ([]proto.NodeAgent, error) {
	raw, err := e.rawAgents(ctx)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	out := make([]proto.NodeAgent, 0, len(raw))
	for _, a := range raw {
		if a.Agent == nil || *a.Agent == "" { // panes without an agent
			continue
		}
		out = append(out, a.toNode(now))
	}
	return out, nil
}

// paneFor resolves a terminal id (or pane id) to a pane id via pane.list.
func (e *Executor) paneFor(ctx context.Context, id string) (string, error) {
	if id == "" {
		return "", proto.Errf(proto.CodeInvalidArgument, "terminal_id required")
	}
	var r struct {
		Panes []struct {
			PaneID     string `json:"pane_id"`
			TerminalID string `json:"terminal_id"`
		} `json:"panes"`
	}
	if err := e.call(ctx, "pane.list", nil, &r); err != nil {
		return "", err
	}
	for _, p := range r.Panes {
		if p.TerminalID == id || p.PaneID == id {
			return p.PaneID, nil
		}
	}
	return "", proto.Errf(proto.CodeNotFound, "terminal "+id+" not found")
}

type paneRef struct {
	PaneID string `json:"pane_id"`
}

// StartReadyTimeout bounds how long Start waits for a new pane's shell.
var (
	StartReadyTimeout  = 15 * time.Second
	StartRetryInterval = 400 * time.Millisecond
	PromptReadyTimeout = 30 * time.Second
)

func (e *Executor) Start(ctx context.Context, p executor.StartParams) (proto.NodeAgent, error) {
	if p.Cwd == "" || p.Runtime == "" || p.Name == "" {
		return proto.NodeAgent{}, proto.Errf(proto.CodeInvalidArgument, "cwd, runtime and name are required")
	}
	// herdr silently falls back to $HOME for a missing cwd; refuse instead.
	if st, err := os.Stat(p.Cwd); err != nil || !st.IsDir() {
		return proto.NodeAgent{}, proto.Errf(proto.CodeNotFound, "cwd does not exist: "+p.Cwd)
	}
	var created struct {
		RootPane  paneRef `json:"root_pane"`
		Workspace struct {
			WorkspaceID string `json:"workspace_id"`
		} `json:"workspace"`
	}
	if p.Worktree != nil {
		wp := map[string]any{"cwd": p.Cwd, "label": p.Name}
		if p.Worktree.Branch != "" {
			wp["branch"] = p.Worktree.Branch
		}
		if p.Worktree.Base != "" {
			wp["base"] = p.Worktree.Base
		}
		if err := e.call(ctx, "worktree.create", wp, &created); err != nil {
			return proto.NodeAgent{}, err
		}
	} else {
		if err := e.call(ctx, "workspace.create", map[string]any{"cwd": p.Cwd, "label": p.Name}, &created); err != nil {
			return proto.NodeAgent{}, err
		}
	}
	if created.RootPane.PaneID == "" {
		return proto.NodeAgent{}, proto.Errf(proto.CodeInternal, "herdr returned no root pane")
	}
	var started struct {
		Agent agentInfo `json:"agent"`
	}
	// A freshly created workspace's shell needs a moment before herdr accepts
	// agent.start on it (agent_pane_busy); retry briefly, then close the
	// workspace we created so failed dispatches leave nothing behind.
	startParams := map[string]any{"name": p.Name, "kind": p.Runtime, "pane_id": created.RootPane.PaneID}
	deadline := time.Now().Add(StartReadyTimeout)
	for {
		err := e.call(ctx, "agent.start", startParams, &started)
		if err == nil {
			break
		}
		if !strings.Contains(err.Error(), "agent_pane_busy") || time.Now().After(deadline) {
			if ws := created.Workspace.WorkspaceID; ws != "" && p.Worktree == nil {
				_ = e.call(context.Background(), "workspace.close", map[string]any{"workspace_id": ws}, nil)
			}
			return proto.NodeAgent{}, err
		}
		select {
		case <-ctx.Done():
			return proto.NodeAgent{}, ctx.Err()
		case <-time.After(StartRetryInterval):
		}
	}
	if started.Agent.PaneID == "" {
		started.Agent.PaneID = created.RootPane.PaneID
	}
	if started.Agent.Name == "" {
		started.Agent.Name = p.Name
	}
	if started.Agent.Agent == nil || *started.Agent.Agent == "" { // herdr only names the kind once it has detected the CLI
		rt := p.Runtime
		started.Agent.Agent = &rt
	}
	if p.Prompt != "" {
		target := started.Agent.Name
		// The runtime CLI takes a while to boot before herdr lists it as an
		// active named agent (agent_not_ready); keep trying until it is.
		var perr error
		promptDeadline := time.Now().Add(PromptReadyTimeout)
		for {
			if perr = e.Prompt(ctx, target, p.Prompt); perr == nil || time.Now().After(promptDeadline) {
				break
			}
			select {
			case <-ctx.Done():
				return proto.NodeAgent{}, ctx.Err()
			case <-time.After(750 * time.Millisecond):
			}
		}
		if perr != nil {
			return proto.NodeAgent{}, perr
		}
	}
	return started.Agent.toNode(time.Now().UTC().Format(time.RFC3339)), nil
}

// Prompt delivers text to an agent. herdr's agent.prompt only accepts an agent
// name, so named agents (everything started via agents.start) go through it;
// agents the user started by hand have no name and get the text typed into
// their pane followed by Enter.
func (e *Executor) Prompt(ctx context.Context, terminalID, text string) error {
	if terminalID == "" || text == "" {
		return proto.Errf(proto.CodeInvalidArgument, "terminal_id and text required")
	}
	agents, err := e.rawAgents(ctx)
	if err != nil {
		return err
	}
	for _, a := range agents {
		if a.TerminalID != terminalID && a.PaneID != terminalID && (a.Name == "" || a.Name != terminalID) {
			continue
		}
		if a.Name != "" {
			return e.call(ctx, "agent.prompt", map[string]any{"target": a.Name, "text": text}, nil)
		}
		if err := e.call(ctx, "pane.send_text", map[string]any{"pane_id": a.PaneID, "text": text}, nil); err != nil {
			return err
		}
		return e.call(ctx, "pane.send_keys", map[string]any{"pane_id": a.PaneID, "keys": []string{"enter"}}, nil)
	}
	return proto.Errf(proto.CodeNotFound, "agent "+terminalID+" not found")
}

func (e *Executor) Stop(ctx context.Context, terminalID string) error {
	pane, err := e.paneFor(ctx, terminalID)
	if err != nil {
		return err
	}
	return e.call(ctx, "pane.close", map[string]any{"pane_id": pane}, nil)
}

func (e *Executor) Read(ctx context.Context, p executor.ReadParams) (string, error) {
	pane, err := e.paneFor(ctx, p.TerminalID)
	if err != nil {
		return "", err
	}
	src, format := p.Source, p.Format
	if src == "" {
		src = "visible"
	}
	if src != "visible" && src != "recent" {
		return "", proto.Errf(proto.CodeInvalidArgument, "source must be visible|recent")
	}
	if format == "" {
		format = "text"
	}
	if format != "text" && format != "ansi" {
		return "", proto.Errf(proto.CodeInvalidArgument, "format must be text|ansi")
	}
	params := map[string]any{"pane_id": pane, "source": src, "format": format, "strip_ansi": format == "text"}
	if p.Lines > 0 {
		params["lines"] = p.Lines
	}
	var r struct {
		Read struct {
			Text string `json:"text"`
		} `json:"read"`
	}
	if err := e.call(ctx, "pane.read", params, &r); err != nil {
		return "", err
	}
	return r.Read.Text, nil
}

func containsUnsafeControlChars(text string) bool {
	for i := 0; i < len(text); i++ {
		b := text[i]
		if b == '\n' || b == '\r' || b == '\t' {
			continue
		}
		if b < 0x20 || b == 0x7f {
			return true
		}
	}
	return false
}

func wrapBracketedPaste(text string) string {
	if strings.ContainsAny(text, "\n\r\t") {
		return "\x1b[200~" + text + "\x1b[201~"
	}
	return text
}

func (e *Executor) paneRevision(ctx context.Context, paneID string) (uint64, error) {
	var r struct {
		Pane struct {
			Revision       uint64 `json:"revision"`
			StateChangeSeq uint64 `json:"state_change_seq"`
		} `json:"pane"`
		Revision       uint64 `json:"revision"`
		StateChangeSeq uint64 `json:"state_change_seq"`
	}
	if err := e.call(ctx, "pane.get", map[string]any{"pane_id": paneID}, &r); err != nil {
		return 0, err
	}
	if r.Pane.Revision > 0 {
		return r.Pane.Revision, nil
	}
	if r.Pane.StateChangeSeq > 0 {
		return r.Pane.StateChangeSeq, nil
	}
	if r.Revision > 0 {
		return r.Revision, nil
	}
	return r.StateChangeSeq, nil
}

func (e *Executor) Input(ctx context.Context, terminalID, text string, keys []string) error {
	return e.InputSafe(ctx, terminalID, text, keys, 0)
}

// InputSafe serializes writes per pane, rejects control-char smuggling,
// checks expectRevision via a fresh pane.get inside the lock (returning
// CodeScreenChanged without sending a byte on drift), and wraps multiline text
// in bracketed paste markers.
func (e *Executor) InputSafe(ctx context.Context, terminalID, text string, keys []string, expectRevision uint64) error {
	if text == "" && len(keys) == 0 {
		return proto.Errf(proto.CodeInvalidArgument, "text or keys required")
	}
	if text != "" && containsUnsafeControlChars(text) {
		return proto.Errf(proto.CodeUnsafeText, "unsafe control characters in input text")
	}
	pane, err := e.paneFor(ctx, terminalID)
	if err != nil {
		return err
	}
	unlock := e.lockPane(pane)
	defer unlock()
	if expectRevision > 0 {
		cur, err := e.paneRevision(ctx, pane)
		if err != nil {
			return err
		}
		if cur != expectRevision {
			return proto.Errf(proto.CodeScreenChanged, fmt.Sprintf("screen changed: expected revision %d, got %d", expectRevision, cur))
		}
	}
	if text != "" {
		if err := e.call(ctx, "pane.send_text", map[string]any{"pane_id": pane, "text": wrapBracketedPaste(text)}, nil); err != nil {
			return err
		}
	}
	if len(keys) > 0 {
		return e.call(ctx, "pane.send_keys", map[string]any{"pane_id": pane, "keys": keys}, nil)
	}
	return nil
}

// Herdr pane.resize adjusts layout, not the PTY window size.
func (e *Executor) Resize(context.Context, string, int, int) error {
	return proto.Errf(proto.CodeUnsupported, "exact terminal resize requires a raw PTY")
}

// Watch maintains an events.subscribe stream and reconnects with backoff.
func (e *Executor) Watch(ctx context.Context, w executor.Watcher) {
	backoff := time.Second
	for ctx.Err() == nil {
		connectedAt, err := e.watchOnce(ctx, w)
		if ctx.Err() != nil {
			return
		}
		w.State(false)
		if !connectedAt.IsZero() && time.Since(connectedAt) > 30*time.Second {
			backoff = time.Second
		}
		if err != nil && e.Logf != nil {
			e.Logf("herdr event stream: %v", err)
		}
		if err == nil { // planned resubscribe, no penalty
			backoff = time.Second
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func (e *Executor) agentPanes(ctx context.Context) ([]string, error) {
	raw, err := e.rawAgents(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(raw))
	for _, a := range raw {
		if a.PaneID != "" {
			ids = append(ids, a.PaneID)
		}
	}
	sort.Strings(ids)
	return ids, nil
}

func same(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (e *Executor) watchOnce(ctx context.Context, w executor.Watcher) (time.Time, error) {
	// Subscribe strictly to broadcast-level events (never pane-scoped subscriptions,
	// because herdr rejects the entire subscription if any single pane closes).
	// Every event acts purely as an invalidation hint triggering a canonical snapshot refresh.
	broadcastTypes := []string{
		"workspace.created", "workspace.closed",
		"tab.created", "tab.closed",
		"pane.created", "pane.closed", "pane.exited", "pane.updated", "pane.agent_detected",
		"layout.updated",
	}
	subs := make([]map[string]any, 0, len(broadcastTypes))
	for _, t := range broadcastTypes {
		subs = append(subs, map[string]any{"type": t})
	}
	c, err := e.dial(ctx)
	if err != nil {
		return time.Time{}, err
	}
	defer c.Close()
	go func() { <-ctx.Done(); c.Close() }()
	b, _ := json.Marshal(map[string]any{"id": "sub", "method": "events.subscribe", "params": map[string]any{"subscriptions": subs}})
	if _, err := c.Write(append(b, '\n')); err != nil {
		return time.Time{}, err
	}
	rd := bufio.NewReaderSize(c, 64<<10)
	var connectedAt time.Time
	for {
		line, err := rd.ReadBytes('\n')
		if err != nil {
			return connectedAt, err
		}
		var probe struct {
			ID    string `json:"id"`
			Error *struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
			Event string `json:"event"`
		}
		if json.Unmarshal(line, &probe) != nil {
			continue
		}
		if probe.ID == "sub" {
			if probe.Error != nil {
				return connectedAt, errors.New(probe.Error.Message)
			}
			connectedAt = time.Now()
			w.State(true)
			w.Trigger() // reconcile anything missed while disconnected
			continue
		}
		w.Trigger()
	}
}
