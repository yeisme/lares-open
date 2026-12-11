package server

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// fakeHerdr mimics the herdr unix socket protocol: one JSON request per line,
// responses {"id","result"|"error"}, plus an events.subscribe stream.
type fakeHerdr struct {
	t    *testing.T
	path string
	mu   sync.Mutex
	ln   net.Listener

	agents []map[string]any
	screen string
	busy   int // agent.start answers agent_pane_busy this many times first
	calls  []string
	subs   []net.Conn
	wg     sync.WaitGroup
}

func newFakeHerdr(t *testing.T) *fakeHerdr {
	dir, err := os.MkdirTemp("", "fh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	f := &fakeHerdr{t: t, path: filepath.Join(dir, "h.sock"), screen: "hello"}
	f.listen()
	t.Cleanup(f.stop)
	return f
}

func agent(tid, pane, name string, st string) map[string]any {
	return map[string]any{"terminal_id": tid, "pane_id": pane, "workspace_id": "w1", "tab_id": "w1:t1",
		"agent": name, "agent_status": st, "cwd": "/work", "terminal_title_stripped": "title " + tid,
		"agent_session": map[string]any{"value": "/s/" + tid + ".jsonl"}, "state_change_seq": 7, "revision": 1}
}

func (f *fakeHerdr) listen() {
	ln, err := net.Listen("unix", f.path)
	if err != nil {
		f.t.Fatal(err)
	}
	f.mu.Lock()
	f.ln = ln
	f.mu.Unlock()
	f.wg.Add(1)
	go func() {
		defer f.wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
}

// stop closes the listener and every subscriber (simulates herdr going away).
func (f *fakeHerdr) stop() {
	f.mu.Lock()
	if f.ln != nil {
		f.ln.Close()
		f.ln = nil
	}
	for _, c := range f.subs {
		c.Close()
	}
	f.subs = nil
	f.mu.Unlock()
	os.Remove(f.path)
}

func (f *fakeHerdr) restart() { f.listen() }

func (f *fakeHerdr) set(fn func()) { f.mu.Lock(); fn(); f.mu.Unlock() }

func (f *fakeHerdr) called() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fakeHerdr) emit(line string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.subs {
		c.Write([]byte(line + "\n"))
	}
}

func (f *fakeHerdr) serve(c net.Conn) {
	rd := bufio.NewReader(c)
	for {
		line, err := rd.ReadBytes('\n')
		if err != nil {
			c.Close()
			return
		}
		var req struct {
			ID     string         `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.Unmarshal(line, &req)
		f.mu.Lock()
		f.calls = append(f.calls, req.Method)
		res, errc := f.handle(req.Method, req.Params)
		if req.Method == "events.subscribe" {
			f.subs = append(f.subs, c)
		}
		var out map[string]any
		if errc != "" {
			out = map[string]any{"id": req.ID, "error": map[string]any{"code": errc, "message": "fake " + errc}}
		} else {
			out = map[string]any{"id": req.ID, "result": res}
		}
		b, _ := json.Marshal(out) // marshal under the lock: agents are mutated by tests
		f.mu.Unlock()
		c.Write(append(b, '\n'))
	}
}

func (f *fakeHerdr) handle(m string, p map[string]any) (any, string) {
	switch m {
	case "ping":
		return map[string]any{"type": "pong", "version": "0.9.5", "protocol": 22}, ""
	case "agent.list":
		return map[string]any{"type": "agent_list", "agents": f.agents}, ""
	case "pane.list":
		ps := []any{}
		for _, a := range f.agents {
			ps = append(ps, map[string]any{"pane_id": a["pane_id"], "terminal_id": a["terminal_id"]})
		}
		return map[string]any{"type": "pane_list", "panes": ps}, ""
	case "pane.read":
		return map[string]any{"type": "pane_read", "read": map[string]any{"text": f.screen, "pane_id": p["pane_id"]}}, ""
	case "workspace.create":
		return map[string]any{"type": "workspace_created", "root_pane": map[string]any{"pane_id": "w9:p1"},
			"workspace": map[string]any{"workspace_id": "w9"}}, ""
	case "agent.start":
		if f.busy > 0 {
			f.busy--
			return nil, "agent_pane_busy"
		}
		a := agent("term_new", "w9:p1", p["kind"].(string), "idle")
		a["name"] = p["name"]
		for _, x := range f.agents { // real herdr: the started agent becomes listable by name
			if x["terminal_id"] == a["terminal_id"] {
				x["name"] = p["name"]
			}
		}
		return map[string]any{"type": "agent_started", "agent": a, "argv": []string{}}, ""
	case "agent.prompt":
		// real herdr only resolves agent names here, not terminal or pane ids
		for _, x := range f.agents {
			if x["name"] != nil && x["name"] == p["target"] {
				return map[string]any{"type": "ok"}, ""
			}
		}
		return nil, "agent_not_ready"
	case "events.subscribe":
		return map[string]any{"type": "subscription_started"}, ""
	}
	return map[string]any{"type": "ok"}, ""
}
