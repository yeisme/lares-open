package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"lares/node/internal/executor"
	"lares/node/internal/herdr"
	"lares/node/internal/proto"
)

const maxStreams = 16

func (s *Server) activeHerdrAttach(terminalID string) *herdr.AttachSession {
	s.smu.Lock()
	defer s.smu.Unlock()
	if s.herdrSessions == nil {
		return nil
	}
	return s.herdrSessions[terminalID]
}

func (s *Server) herdrAttachTarget(ctx context.Context, terminalID string) (string, error) {
	agents, err := s.Exec.List(ctx)
	if err != nil {
		return "", err
	}
	for _, a := range agents {
		if (a.TerminalID != terminalID && a.PaneID != terminalID) || a.PaneID == "" {
			continue
		}
		if a.Name != "" {
			return a.Name, nil
		}
		return a.PaneID, nil
	}
	return "", proto.Errf(proto.CodeUnsupported, "no Herdr attach target for terminal")
}

func (s *Server) attach(ctx context.Context, params json.RawMessage) (any, func(), error) {
	var p struct {
		TerminalID   string `json:"terminal_id"`
		Takeover     bool   `json:"takeover"`
		Format       string `json:"format"`
		Mode         string `json:"mode"` // "" | "raster" | "raw" | "auto" | "herdr_attach"
		Cols         int    `json:"cols"`
		Rows         int    `json:"rows"`
		HistoryLines *int   `json:"history_lines"`
	}
	if err := decode(params, &p); err != nil {
		return nil, nil, err
	}
	if p.TerminalID == "" {
		return nil, nil, proto.Errf(proto.CodeInvalidArgument, "terminal_id required")
	}
	if p.Format != "" && p.Format != "ansi" {
		return nil, nil, proto.Errf(proto.CodeInvalidArgument, "format must be ansi")
	}

	if p.Mode == "herdr_attach" {
		target, err := s.herdrAttachTarget(ctx, p.TerminalID)
		var sess *herdr.AttachSession
		if err == nil {
			sess, err = herdr.AttachHerdrPTY(ctx, s.HerdrBin, target, p.Takeover)
		}
		if err == nil {
			if p.Cols >= 20 && p.Cols <= 300 && p.Rows >= 8 && p.Rows <= 120 {
				_ = sess.Resize(p.Cols, p.Rows)
			}
			s.smu.Lock()
			if len(s.streams) >= maxStreams {
				s.smu.Unlock()
				sess.Close()
				return nil, nil, proto.Errf(proto.CodeBusy, "too many terminal streams")
			}
			s.streamN++
			id := fmt.Sprintf("st%d", s.streamN)
			sctx, cancel := context.WithCancel(context.Background())
			if s.herdrSessions == nil {
				s.herdrSessions = map[string]*herdr.AttachSession{}
			}
			s.herdrSessions[p.TerminalID] = sess
			cleanup := func() {
				cancel()
				sess.Close()
				s.smu.Lock()
				if s.herdrSessions[p.TerminalID] == sess {
					delete(s.herdrSessions, p.TerminalID)
				}
				s.smu.Unlock()
			}
			s.streams[id] = cleanup
			s.smu.Unlock()
			res := map[string]any{
				"stream_id":        id,
				"mode":             "herdr_attach",
				"resize_supported": true,
			}
			after := func() {
				s.runRawStream(sctx, id, p.TerminalID, sess.Sub)
				s.smu.Lock()
				if s.herdrSessions[p.TerminalID] == sess {
					delete(s.herdrSessions, p.TerminalID)
				}
				s.smu.Unlock()
			}
			return res, func() { go after() }, nil
		}
		var pe *proto.Error
		if !errors.As(err, &pe) || pe.Code != proto.CodeUnsupported {
			return nil, nil, err
		}
		// Unsupported (e.g. herdr binary missing or non-unix): honestly fall back to raster snapshot stream.
	}

	// Prefer verbatim raw PTY passthrough when requested and supported by the executor.
	if p.Mode == "raw" || p.Mode == "auto" {
		if rs, ok := s.Exec.(executor.RawStreamer); ok {
			sub, err := rs.SubscribeRaw(ctx, p.TerminalID)
			if err == nil {
				// Apply initial browser viewport size before streaming so first redraw matches cols×rows.
				resizeSupported := false
				if resizer, rok := s.Exec.(executor.Resizer); rok {
					resizeSupported = true
					if p.Cols >= 20 && p.Cols <= 300 && p.Rows >= 8 && p.Rows <= 120 {
						_ = resizer.Resize(ctx, p.TerminalID, p.Cols, p.Rows)
					}
				}
				s.smu.Lock()
				if len(s.streams) >= maxStreams {
					s.smu.Unlock()
					sub.Close()
					return nil, nil, proto.Errf(proto.CodeBusy, "too many terminal streams")
				}
				s.streamN++
				id := fmt.Sprintf("st%d", s.streamN)
				sctx, cancel := context.WithCancel(context.Background())
				s.streams[id] = func() {
					cancel()
					sub.Close()
				}
				s.smu.Unlock()
				res := map[string]any{
					"stream_id":        id,
					"mode":             "raw",
					"resize_supported": resizeSupported,
				}
				if len(sub.Initial) > 0 {
					res["initial_b64"] = base64.StdEncoding.EncodeToString(sub.Initial)
				}
				after := func() { s.runRawStream(sctx, id, p.TerminalID, sub) }
				return res, func() { go after() }, nil
			}
			var pe *proto.Error
			if !errors.As(err, &pe) || pe.Code != proto.CodeUnsupported {
				return nil, nil, err
			}
			// Unsupported (e.g., Herdr protocol 22 pane): honestly fall back to raster snapshot stream.
		}
	}

	histLines := 120
	if p.HistoryLines != nil {
		histLines = *p.HistoryLines
	}
	if histLines < 0 {
		histLines = 0
	}
	if histLines > 1000 {
		histLines = 1000
	}
	rp := executor.ReadParams{TerminalID: p.TerminalID, Source: "visible", Format: "ansi"}
	first, err := s.Exec.Read(ctx, rp)
	if err != nil {
		return nil, nil, err
	}
	var history string
	if histLines > 0 {
		if h, herr := s.Exec.Read(ctx, executor.ReadParams{TerminalID: p.TerminalID, Source: "recent", Lines: histLines, Format: "ansi"}); herr == nil {
			history = h
		}
	}
	s.smu.Lock()
	if len(s.streams) >= maxStreams {
		s.smu.Unlock()
		return nil, nil, proto.Errf(proto.CodeBusy, "too many terminal streams")
	}
	s.streamN++
	id := fmt.Sprintf("st%d", s.streamN)
	// Streams outlive the request context; they end on detach or shutdown.
	sctx, cancel := context.WithCancel(context.Background())
	s.streams[id] = cancel
	s.smu.Unlock()
	after := func() { s.runStream(sctx, id, rp, first) }
	res := map[string]any{
		"stream_id":        id,
		"mode":             "raster",
		"resize_supported": false,
	}
	if history != "" {
		res["history"] = history
	}
	return res, func() { go after() }, nil
}

func (s *Server) runRawStream(ctx context.Context, id, terminalID string, sub *executor.RawSubscription) {
	defer func() {
		sub.Close()
		s.smu.Lock()
		delete(s.streams, id)
		s.smu.Unlock()
	}()
	var seq int
	for {
		select {
		case <-ctx.Done():
			return
		case chunk, ok := <-sub.Ch:
			if !ok {
				return
			}
			// Coalesce immediately-ready consecutive chunks up to 32 KiB to keep WS frame overhead low.
			buf := chunk
			for len(buf) < 32<<10 {
				select {
				case more, ok2 := <-sub.Ch:
					if !ok2 {
						goto send
					}
					buf = append(buf, more...)
				default:
					goto send
				}
			}
		send:
			if len(buf) == 0 {
				continue
			}
			seq++
			s.event("terminal.data", map[string]any{
				"stream_id":   id,
				"terminal_id": terminalID,
				"seq":         seq,
				"data_b64":    base64.StdEncoding.EncodeToString(buf),
			})
		}
	}
}

func (s *Server) runStream(ctx context.Context, id string, rp executor.ReadParams, first string) {
	var seq int
	last := first
	emit := func(text string) {
		seq++
		s.event("terminal.frame", map[string]any{"stream_id": id, "terminal_id": rp.TerminalID, "seq": seq, "text": text})
	}
	emit(first)
	t := time.NewTicker(s.FrameEvery)
	defer t.Stop()
	fails := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		text, err := s.Exec.Read(rctx, rp)
		cancel()
		if err != nil {
			fails++
			if pe, ok := err.(*proto.Error); (ok && pe.Code == proto.CodeNotFound) || fails > 40 {
				s.smu.Lock()
				delete(s.streams, id)
				s.smu.Unlock()
				return
			}
			continue
		}
		fails = 0
		if text != last {
			last = text
			emit(text)
		}
	}
}

func (s *Server) closeStreams() {
	s.smu.Lock()
	cancels := make([]context.CancelFunc, 0, len(s.streams))
	for id, c := range s.streams {
		cancels = append(cancels, c)
		delete(s.streams, id)
	}
	for tid := range s.herdrSessions {
		delete(s.herdrSessions, tid)
	}
	s.smu.Unlock()
	for _, c := range cancels {
		c()
	}
}
