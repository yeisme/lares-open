// Package server implements the lares.node.v1 stdio protocol.
package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"lares/node/internal/enrich"
	"lares/node/internal/executor"
	"lares/node/internal/fsx"
	"lares/node/internal/gitx"
	"lares/node/internal/herdr"
	"lares/node/internal/ports"
	"lares/node/internal/proto"
	"lares/node/internal/quota"
	"lares/node/internal/sessionlog"
	"lares/node/internal/sysinfo"
	"lares/node/internal/tunnel"
)

type Server struct {
	Version string
	Exec    executor.Executor
	Log     *log.Logger

	SampleEvery  time.Duration // default 10s
	PollEvery    time.Duration // fallback poll when the event stream is down, default 5s
	ReconcileInt time.Duration // reconcile when connected, default 30s
	FrameEvery   time.Duration // terminal mirror poll, default 250ms
	Home         string
	// HerdrBin optionally overrides the `herdr` binary path used by mode="herdr_attach".
	HerdrBin string
	// DevHostGit enables worktree dispatch and Git transfer/diff RPCs.
	DevHostGit bool
	// NoRuntimeVersions skips `--version` probing of agent CLIs (tests).
	NoRuntimeVersions bool

	wmu sync.Mutex
	out io.Writer

	hiCh   chan any
	loCh   chan any
	wrDone chan struct{}

	coll sysinfo.Collector
	cmu  sync.Mutex

	obs    observer
	tun    *tunnel.Manager
	enrich *enrich.Engine

	smu           sync.Mutex
	streams       map[string]context.CancelFunc
	herdrSessions map[string]*herdr.AttachSession
	streamN       int
}

func New(version string, ex executor.Executor, logger *log.Logger) *Server {
	if logger == nil {
		logger = log.New(os.Stderr, "lares-node: ", log.LstdFlags)
	}
	h, _ := os.UserHomeDir()
	s := &Server{Version: version, Exec: ex, Log: logger, Home: h,
		DevHostGit:  gitx.EnabledFromEnv(),
		SampleEvery: 10 * time.Second, PollEvery: 5 * time.Second,
		ReconcileInt: 30 * time.Second, FrameEvery: 250 * time.Millisecond,
		enrich:        enrich.New(),
		streams:       map[string]context.CancelFunc{},
		herdrSessions: map[string]*herdr.AttachSession{}}
	s.tun = tunnel.NewManager(s)
	return s
}

func (s *Server) EmitTunnelData(channelID, dataB64 string) {
	s.enqueue(false, proto.Event{T: "evt", Event: "tunnel.data", Data: map[string]string{"channel_id": channelID, "data_b64": dataB64}})
}

func (s *Server) EmitTunnelClose(channelID, reason string) {
	s.enqueue(true, proto.Event{T: "evt", Event: "tunnel.close", Data: map[string]string{"channel_id": channelID, "reason": reason}})
}

// Hello builds the handshake payload.
func (s *Server) Hello(ctx context.Context) proto.Hello {
	caps := []string{"telemetry", "agents", "terminal.mirror", "terminal.raw", "session.transcript", "fs.read", "ports.discover", "tunnel", "quota.local", "quota.agents", "drain"}
	if s.DevHostGit {
		caps = append(caps, "dev_host_git", "worktree", "git.bundle", "git.diff", "git.porcelain", "git.worktree", "fs.search")
	}
	return proto.Hello{
		Protocol: proto.Protocol, NodeVersion: s.Version,
		MachineID: sysinfo.MachineID(), Hostname: sysinfo.Hostname(),
		OS: runtime.GOOS, Arch: runtime.GOARCH, KindHint: sysinfo.KindHint(),
		Executor: s.Exec.Name(), Herdr: s.Exec.Info(ctx),
		Runtimes:     sysinfo.Runtimes(ctx, !s.NoRuntimeVersions),
		Capabilities: caps,
	}
}

func (s *Server) writeRaw(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		s.Log.Printf("marshal: %v", err)
		return
	}
	if len(b) > proto.MaxFrame {
		if r, ok := v.(proto.Response); ok {
			b, _ = json.Marshal(proto.Response{T: "res", ID: r.ID, Error: proto.Errf(proto.CodeInternal, "result exceeds 4 MiB frame limit")})
		} else {
			s.Log.Printf("dropping oversize frame (%d bytes)", len(b))
			return
		}
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, _ = s.out.Write(append(b, '\n'))
}

func (s *Server) enqueue(high bool, v any) {
	if s.hiCh == nil {
		s.writeRaw(v)
		return
	}
	if high {
		select {
		case s.hiCh <- v:
		case <-s.wrDone:
		}
		return
	}
	select {
	case s.loCh <- v:
	case <-s.wrDone:
	}
}

func (s *Server) write(v any) {
	s.enqueue(true, v)
}

func (s *Server) event(name string, data any) {
	s.enqueue(true, proto.Event{T: "evt", Event: name, Data: data})
}

// Serve runs the protocol until in hits EOF or ctx is cancelled.
func (s *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	s.out = out
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	s.hiCh = make(chan any, 256)
	s.loCh = make(chan any, 256)
	s.wrDone = make(chan struct{})
	var writerWG sync.WaitGroup
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		for {
			select {
			case v := <-s.hiCh:
				s.writeRaw(v)
			default:
				select {
				case v := <-s.hiCh:
					s.writeRaw(v)
				case v := <-s.loCh:
					s.writeRaw(v)
				case <-ctx.Done():
					for {
						select {
						case v := <-s.hiCh:
							s.writeRaw(v)
						default:
							return
						}
					}
				}
			}
		}
	}()

	s.event("hello", s.Hello(ctx))
	s.obs.init(s)

	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); s.Exec.Watch(ctx, &s.obs) }()
	go func() { defer wg.Done(); s.obs.loop(ctx) }()
	go func() { defer wg.Done(); s.sampleLoop(ctx) }()

	// Reading stdin can't be interrupted (fd 0 is usually not pollable), so it
	// runs in its own goroutine and Serve also returns when ctx is done
	// (SIGTERM) instead of waiting for the Hub to hang up.
	type frame struct {
		line []byte
		err  error
	}
	frames := make(chan frame)
	go func() {
		rd := bufio.NewReaderSize(in, 64<<10)
		for {
			line, err := readFrame(rd)
			select {
			case frames <- frame{line, err}:
			case <-ctx.Done():
				return
			}
			if err != nil && err != errTooLong {
				return
			}
		}
	}()
	var reqWG sync.WaitGroup
loop:
	for {
		select {
		case <-ctx.Done():
			break loop
		case f := <-frames:
			if f.err == errTooLong {
				s.write(proto.Response{T: "res", ID: json.RawMessage("null"), Error: proto.Errf(proto.CodeInvalidArgument, "frame exceeds 4 MiB")})
				continue
			}
			if len(bytes.TrimSpace(f.line)) > 0 {
				s.dispatchLine(ctx, f.line, &reqWG)
			}
			if f.err != nil {
				break loop
			}
		}
	}
	cancel()
	close(s.wrDone)
	s.closeStreams()
	s.tun.CloseAll()
	wg.Wait()
	reqWG.Wait()
	// A request already spawning its PTY at EOF may have registered after the first pass.
	s.closeStreams()
	writerWG.Wait()
	return nil
}

var errTooLong = fmt.Errorf("frame too long")

// readFrame reads one line, discarding (and reporting) lines over MaxFrame.
func readFrame(rd *bufio.Reader) ([]byte, error) {
	var buf []byte
	tooLong := false
	for {
		chunk, err := rd.ReadSlice('\n')
		if !tooLong {
			buf = append(buf, chunk...)
			if len(buf) > proto.MaxFrame {
				tooLong, buf = true, nil
			}
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if tooLong {
			return nil, errTooLong
		}
		return buf, err
	}
}

func (s *Server) dispatchLine(ctx context.Context, line []byte, wg *sync.WaitGroup) {
	var req proto.Request
	if err := json.Unmarshal(line, &req); err != nil {
		s.write(proto.Response{T: "res", ID: json.RawMessage("null"), Error: proto.Errf(proto.CodeInvalidArgument, "bad json: "+err.Error())})
		return
	}
	if req.T != "req" && req.T != "" {
		return // ignore non-request frames
	}
	id := req.ID
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		rctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		res, after, err := s.handle(rctx, req.Method, req.Params)
		resp := proto.Response{T: "res", ID: id}
		if err != nil {
			if pe, ok := err.(*proto.Error); ok {
				resp.Error = pe
			} else {
				resp.Error = proto.Errf(proto.CodeInternal, err.Error())
			}
		} else {
			if res == nil {
				res = struct{}{}
			}
			resp.Result = res
		}
		s.write(resp)
		if after != nil && err == nil {
			after()
		}
	}()
}

func decode(params json.RawMessage, v any) error {
	if len(bytes.TrimSpace(params)) == 0 || string(bytes.TrimSpace(params)) == "null" {
		params = []byte("{}")
	}
	if err := json.Unmarshal(params, v); err != nil {
		return proto.Errf(proto.CodeInvalidArgument, "bad params: "+err.Error())
	}
	return nil
}

func (s *Server) handle(ctx context.Context, method string, params json.RawMessage) (any, func(), error) {
	if !s.DevHostGit && strings.HasPrefix(method, "git.") {
		return nil, nil, proto.Errf(proto.CodeUnsupported, "extension_disabled: dev_host_git is disabled")
	}
	// Mira v7 source-control + IDE surface (git.* write ops, fs.* search/quick-open,
	// quota.agents 7-native-agent quota).
	if strings.HasPrefix(method, "git.") || strings.HasPrefix(method, "fs.") || method == "quota.agents" {
		if res, handled, err := s.handleMiraRPC(ctx, method, params); handled {
			return res, nil, err
		}
	}
	if !s.DevHostGit {
		switch method {
		case "git.status", "git.bundle", "git.apply", "git.diff":
			return nil, nil, proto.Errf(proto.CodeUnsupported, "extension_disabled: dev_host_git is disabled")
		}
	}
	switch method {
	case "ping":
		return map[string]string{"now": time.Now().UTC().Format(time.RFC3339Nano)}, nil, nil
	case "telemetry.sample":
		return s.sample(), nil, nil
	case "agents.list":
		agents, state := s.obs.refresh(ctx)
		return map[string]any{"agents": agents, "observability": state}, nil, nil
	case "agents.start":
		var p struct {
			Cwd      string             `json:"cwd"`
			Runtime  string             `json:"runtime"`
			Name     string             `json:"name"`
			Prompt   string             `json:"prompt"`
			PtyMode  string             `json:"pty_mode"`
			Worktree *executor.Worktree `json:"worktree"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if p.Worktree != nil && !s.DevHostGit {
			return nil, nil, proto.Errf(proto.CodeUnsupported, "extension_disabled: dev_host_git is disabled")
		}
		a, err := s.Exec.Start(ctx, executor.StartParams{Cwd: expandHome(p.Cwd), Runtime: p.Runtime, Name: p.Name, Prompt: p.Prompt, PtyMode: p.PtyMode, Worktree: p.Worktree})
		if err != nil {
			return nil, nil, err
		}
		s.obs.kick()
		return map[string]any{"agent": a}, nil, nil
	case "agents.prompt":
		var p struct {
			TerminalID string `json:"terminal_id"`
			Text       string `json:"text"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if err := s.Exec.Prompt(ctx, p.TerminalID, p.Text); err != nil {
			return nil, nil, err
		}
		return map[string]bool{"delivered": true}, nil, nil
	case "agents.stop":
		var p struct {
			TerminalID string `json:"terminal_id"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if err := s.Exec.Stop(ctx, p.TerminalID); err != nil {
			return nil, nil, err
		}
		s.obs.kick()
		return map[string]bool{"stopped": true}, nil, nil
	case "agents.read":
		var p struct {
			TerminalID string `json:"terminal_id"`
			Source     string `json:"source"`
			Lines      int    `json:"lines"`
			Format     string `json:"format"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		t, err := s.Exec.Read(ctx, executor.ReadParams{TerminalID: p.TerminalID, Source: p.Source, Lines: p.Lines, Format: p.Format})
		if err != nil {
			return nil, nil, err
		}
		return map[string]string{"text": t}, nil, nil
	case "acp.mirror":
		if os.Getenv("PA_ACP_HERDR_MIRROR") != "1" {
			return nil, nil, proto.Errf(proto.CodeUnsupported, "ACP mirror is disabled")
		}
		var p struct {
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		primary := s.Exec
		if hybrid, ok := primary.(*executor.Hybrid); ok {
			primary = hybrid.Primary
		}
		h, ok := primary.(*herdr.Executor)
		if !ok {
			return nil, nil, proto.Errf(proto.CodeUnsupported, "ACP mirror requires Herdr")
		}
		result, err := h.MirrorCall(ctx, p.Method, p.Params)
		return result, nil, err
	case "terminal.attach":
		return s.attach(ctx, params)
	case "terminal.detach":
		var p struct {
			StreamID string `json:"stream_id"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		s.smu.Lock()
		c, ok := s.streams[p.StreamID]
		delete(s.streams, p.StreamID)
		s.smu.Unlock()
		if ok {
			c()
		}
		return struct{}{}, nil, nil
	case "terminal.input":
		var p struct {
			TerminalID     string   `json:"terminal_id"`
			Text           string   `json:"text"`
			Keys           []string `json:"keys"`
			ExpectRevision uint64   `json:"expect_revision"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if si, ok := s.Exec.(executor.SafeInputter); ok {
			if err := si.InputSafe(ctx, p.TerminalID, p.Text, p.Keys, p.ExpectRevision); err != nil {
				return nil, nil, err
			}
		} else if err := s.Exec.Input(ctx, p.TerminalID, p.Text, p.Keys); err != nil {
			return nil, nil, err
		}
		return struct{}{}, nil, nil
	case "terminal.input_raw":
		var p struct {
			TerminalID string `json:"terminal_id"`
			DataB64    string `json:"data_b64"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if p.TerminalID == "" || p.DataB64 == "" {
			return nil, nil, proto.Errf(proto.CodeInvalidArgument, "terminal_id and data_b64 required")
		}
		raw, err := base64.StdEncoding.DecodeString(p.DataB64)
		if err != nil || len(raw) == 0 || len(raw) > 64<<10 {
			return nil, nil, proto.Errf(proto.CodeInvalidArgument, "invalid data_b64")
		}
		if sess := s.activeHerdrAttach(p.TerminalID); sess != nil {
			if err := sess.Write(raw); err == nil {
				return struct{}{}, nil, nil
			}
		}
		if rs, ok := s.Exec.(executor.RawStreamer); ok {
			if err := rs.WriteRaw(ctx, p.TerminalID, raw); err == nil {
				return struct{}{}, nil, nil
			} else {
				var pe *proto.Error
				if !errors.As(err, &pe) || pe.Code != proto.CodeUnsupported {
					return nil, nil, err
				}
			}
		}
		// Fallback for raster-only executors (e.g., Herdr pane): send verbatim text bytes.
		if err := s.Exec.Input(ctx, p.TerminalID, string(raw), nil); err != nil {
			return nil, nil, err
		}
		return struct{}{}, nil, nil
	case "terminal.resize":
		var p struct {
			TerminalID string `json:"terminal_id"`
			Cols       int    `json:"cols"`
			Rows       int    `json:"rows"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if p.TerminalID == "" {
			return nil, nil, proto.Errf(proto.CodeInvalidArgument, "terminal_id required")
		}
		if p.Cols < 20 || p.Cols > 300 || p.Rows < 8 || p.Rows > 120 {
			return nil, nil, proto.Errf(proto.CodeInvalidArgument, "cols must be 20..300 and rows 8..120")
		}
		if sess := s.activeHerdrAttach(p.TerminalID); sess != nil {
			if err := sess.Resize(p.Cols, p.Rows); err == nil {
				return map[string]bool{"resized": true}, nil, nil
			}
		}
		resizer, ok := s.Exec.(executor.Resizer)
		if !ok {
			return nil, nil, proto.Errf(proto.CodeUnsupported, "terminal.resize is not supported by executor")
		}
		if err := resizer.Resize(ctx, p.TerminalID, p.Cols, p.Rows); err != nil {
			return nil, nil, err
		}
		return map[string]bool{"resized": true}, nil, nil
	case "transcript.read":
		var p struct {
			SessionPath string `json:"session_path"`
			SessionKind string `json:"session_kind"`
			Runtime     string `json:"runtime"`
			Limit       int    `json:"limit"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		res, err := sessionlog.Read(s.Home, p.Runtime, p.SessionPath, p.SessionKind, p.Limit)
		if err != nil {
			return nil, nil, err
		}
		return res, nil, nil
	case "metrics.read":
		var p struct {
			SessionPath string `json:"session_path"`
			Runtime     string `json:"runtime"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if s.enrich == nil {
			s.enrich = enrich.New()
		}
		res, err := s.enrich.Read(s.Home, p.Runtime, p.SessionPath)
		if err != nil {
			return nil, nil, err
		}
		return res, nil, nil
	case "git.status":
		var p struct {
			Cwd string `json:"cwd"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		st, err := gitx.GetStatus(ctx, expandHome(p.Cwd))
		if err != nil {
			return nil, nil, err
		}
		return st, nil, nil
	case "git.bundle":
		var p struct {
			Cwd string `json:"cwd"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		b, err := gitx.MakeBundle(ctx, expandHome(p.Cwd))
		if err != nil {
			return nil, nil, err
		}
		return b, nil, nil
	case "git.apply":
		var p struct {
			Cwd       string `json:"cwd"`
			BundleB64 string `json:"bundle_b64"`
			Patch     string `json:"patch"`
			Branch    string `json:"branch"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if err := gitx.Apply(ctx, expandHome(p.Cwd), p.BundleB64, p.Patch, p.Branch); err != nil {
			return nil, nil, err
		}
		return map[string]bool{"applied": true}, nil, nil
	case "git.diff":
		var p struct {
			Cwd    string `json:"cwd"`
			Path   string `json:"path"`
			Staged bool   `json:"staged"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		res, err := gitx.Diff(ctx, expandHome(p.Cwd), p.Path, p.Staged)
		if err != nil {
			return nil, nil, err
		}
		return res, nil, nil
	case "fs.roots":
		var p struct {
			ThreadCwd string `json:"thread_cwd"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		return map[string]any{"roots": fsx.Roots(ctx, s.Home, p.ThreadCwd)}, nil, nil
	case "fs.list":
		var p struct {
			Root       string `json:"root"`
			Path       string `json:"path"`
			ShowHidden bool   `json:"show_hidden"`
			Limit      int    `json:"limit"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		evalRoot, cleanRel, entries, truncated, err := fsx.List(ctx, s.Home, p.Root, p.Path, p.ShowHidden, p.Limit)
		if err != nil {
			return nil, nil, err
		}
		return map[string]any{"root": evalRoot, "path": cleanRel, "entries": entries, "truncated": truncated}, nil, nil
	case "fs.search":
		var p struct {
			Root  string `json:"root"`
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		evalRoot, entries, truncated, err := fsx.Search(ctx, s.Home, p.Root, p.Query, p.Limit)
		if err != nil {
			return nil, nil, err
		}
		return map[string]any{"root": evalRoot, "entries": entries, "truncated": truncated}, nil, nil
	case "fs.read":
		var p struct {
			Root        string `json:"root"`
			Path        string `json:"path"`
			OffsetBytes int64  `json:"offset_bytes"`
			MaxBytes    int    `json:"max_bytes"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		res, err := fsx.Read(s.Home, p.Root, p.Path, p.OffsetBytes, p.MaxBytes)
		if err != nil {
			return nil, nil, err
		}
		return res, nil, nil
	case "ports.list":
		var p struct {
			IncludeSystem bool `json:"include_system"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		list, err := ports.List(ctx, p.IncludeSystem)
		if err != nil {
			return nil, nil, err
		}
		return map[string]any{"ports": list}, nil, nil
	case "tunnel.open":
		var p struct {
			ChannelID  string `json:"channel_id"`
			TargetHost string `json:"target_host"`
			TargetPort int    `json:"target_port"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if err := s.tun.Open(ctx, p.ChannelID, p.TargetHost, p.TargetPort); err != nil {
			return nil, nil, err
		}
		return map[string]bool{"opened": true}, nil, nil
	case "tunnel.data":
		var p struct {
			ChannelID string `json:"channel_id"`
			DataB64   string `json:"data_b64"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		if err := s.tun.Write(p.ChannelID, p.DataB64); err != nil {
			return nil, nil, err
		}
		return struct{}{}, nil, nil
	case "tunnel.ack":
		var p struct {
			ChannelID string `json:"channel_id"`
			Bytes     int    `json:"bytes"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		s.tun.Ack(p.ChannelID, p.Bytes)
		return struct{}{}, nil, nil
	case "tunnel.close":
		var p struct {
			ChannelID string `json:"channel_id"`
			Reason    string `json:"reason"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		s.tun.Close(p.ChannelID, p.Reason)
		return struct{}{}, nil, nil
	case "quota.read":
		return map[string]any{"accounts": quota.Read(s.Home, sysinfo.Hostname())}, nil, nil
	case "node.drain":
		var p struct {
			TimeoutMS int64 `json:"timeout_ms"`
		}
		if err := decode(params, &p); err != nil {
			return nil, nil, err
		}
		return s.drain(ctx, time.Duration(p.TimeoutMS)*time.Millisecond)
	}
	return nil, nil, proto.Errf(proto.CodeUnsupported, "unknown method "+strconv.Quote(method))
}

func (s *Server) sample() proto.Sample {
	s.cmu.Lock()
	defer s.cmu.Unlock()
	return s.coll.Sample()
}

func (s *Server) sampleLoop(ctx context.Context) {
	s.sample() // prime cpu delta
	t := time.NewTicker(s.SampleEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.event("sample", s.sample())
		}
	}
}

func (s *Server) drain(ctx context.Context, timeout time.Duration) (any, func(), error) {
	deadline := time.Now().Add(timeout)
	for {
		agents, state := s.obs.refresh(ctx)
		if state == proto.ObsDisconnected && len(agents) == 0 && s.obs.lastErr() != nil {
			return nil, nil, proto.Errf(proto.CodeHerdrUnavailable, s.obs.lastErr().Error())
		}
		busy := 0
		for _, a := range agents {
			if a.Status == "working" {
				busy++
			}
		}
		if busy == 0 {
			return map[string]any{"drained": true, "busy_agents": 0}, nil, nil
		}
		if !time.Now().Before(deadline) {
			return map[string]any{"drained": false, "busy_agents": busy}, nil, nil
		}
		select {
		case <-ctx.Done():
			return map[string]any{"drained": false, "busy_agents": busy}, nil, nil
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// expandHome resolves a leading "~/" against this machine's home directory:
// the Hub doesn't know remote home paths, so it sends them as "~/...".
func expandHome(p string) string {
	if p != "~" && !strings.HasPrefix(p, "~/") {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return p
	}
	return filepath.Join(home, strings.TrimPrefix(p, "~"))
}
