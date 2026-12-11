package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Stable error codes returned by SetServerChoice. The renderer maps them to user-facing text.
const (
	errInvalidOrigin       = "invalid_origin"
	errUnreachable         = "unreachable"
	errNotPersonalAssist   = "not_personal_assistant"
	errForbiddenCall       = "forbidden"
	errServerChoiceLocked  = "locked"
	serverModeLocal        = "local"
	serverModeRemote       = "remote"
	serverChoiceFile       = "server.json"
	serverProbeTimeout     = 4 * time.Second
	serverProbeMaxBodySize = 64 << 10
)

type serverChoiceFileData struct {
	Mode   string `json:"mode"`
	Origin string `json:"origin,omitempty"`
}

// ServerChoice is the JSON-safe view of the current server selection.
type ServerChoice struct {
	Configured bool   `json:"configured"`
	Mode       string `json:"mode"`
	Origin     string `json:"origin"`
	Locked     bool   `json:"locked"`
}

// serverState owns the switchable proxy target and its persistence in userData/server.json.
type serverState struct {
	mu          sync.Mutex
	path        string
	locked      bool // PA_API_ORIGIN wins over any saved choice
	configured  bool
	mode        string
	origin      string // current proxy target
	localOrigin func() string
	apply       func(origin string)
	client      *http.Client
}

func newServerState(userData string, c desktopConfig, localOrigin func() string, apply func(string)) *serverState {
	s := &serverState{
		path: filepath.Join(userData, serverChoiceFile), locked: c.apiLocked, origin: c.apiOrigin,
		localOrigin: localOrigin, apply: apply,
		client: &http.Client{
			Timeout:       serverProbeTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if s.locked {
		s.configured, s.mode = true, serverModeRemote
		if isLoopbackHost(hostnameOf(c.apiOrigin)) {
			s.mode = serverModeLocal
		}
		return s
	}
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return s
	}
	var f serverChoiceFileData
	if json.Unmarshal(raw, &f) != nil {
		return s
	}
	switch f.Mode {
	case serverModeLocal:
		s.configured, s.mode, s.origin = true, serverModeLocal, s.local(c.apiOrigin)
	case serverModeRemote:
		if o, err := validateRemoteOrigin(f.Origin); err == nil {
			s.configured, s.mode, s.origin = true, serverModeRemote, o
		}
	}
	return s
}

func (s *serverState) local(fallback string) string {
	if s.localOrigin != nil {
		if o := s.localOrigin(); o != "" {
			return o
		}
	}
	return fallback
}

func hostnameOf(origin string) string {
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

func isLoopbackHost(h string) bool {
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// validateRemoteOrigin accepts https origins, plus plain http for loopback hosts only.
func validateRemoteOrigin(value string) (string, error) {
	value = strings.TrimSpace(value)
	u, err := url.Parse(value)
	if err != nil || u.User != nil || u.Hostname() == "" || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New(errInvalidOrigin)
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !isLoopbackHost(u.Hostname()) {
			return "", errors.New(errInvalidOrigin)
		}
	default:
		return "", errors.New(errInvalidOrigin)
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

func (s *serverState) get() ServerChoice {
	s.mu.Lock()
	defer s.mu.Unlock()
	return ServerChoice{Configured: s.configured, Mode: s.mode, Origin: s.origin, Locked: s.locked}
}

// probe checks that origin answers GET /v1/auth/session like a Personal Assistant control plane.
func (s *serverState) probe(ctx context.Context, origin string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/v1/auth/session", nil)
	if err != nil {
		return errors.New(errInvalidOrigin)
	}
	req.Header.Set("Accept", "application/json")
	res, err := s.client.Do(req)
	if err != nil {
		return errors.New(errUnreachable)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New(errNotPersonalAssist)
	}
	var body struct {
		Mode          string `json:"mode"`
		Authenticated *bool  `json:"authenticated"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(nil, res.Body, serverProbeMaxBodySize))
	if dec.Decode(&body) != nil || body.Mode == "" || body.Authenticated == nil {
		return errors.New(errNotPersonalAssist)
	}
	return nil
}

func (s *serverState) set(ctx context.Context, mode, origin string) (ServerChoice, error) {
	s.mu.Lock()
	locked := s.locked
	s.mu.Unlock()
	if locked {
		return ServerChoice{}, errors.New(errServerChoiceLocked)
	}
	var target string
	switch mode {
	case serverModeLocal:
		target = s.local("http://127.0.0.1:4319")
	case serverModeRemote:
		o, err := validateRemoteOrigin(origin)
		if err != nil {
			return ServerChoice{}, err
		}
		if err := s.probe(ctx, o); err != nil {
			return ServerChoice{}, err
		}
		target = o
	default:
		return ServerChoice{}, errors.New(errInvalidOrigin)
	}
	data, _ := json.Marshal(serverChoiceFileData{Mode: mode, Origin: map[bool]string{true: target}[mode == serverModeRemote]})
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return ServerChoice{}, err
	}
	if err := os.WriteFile(s.path, data, 0o600); err != nil {
		return ServerChoice{}, err
	}
	s.mu.Lock()
	s.configured, s.mode, s.origin = true, mode, target
	s.mu.Unlock()
	if s.apply != nil {
		s.apply(target)
	}
	return s.get(), nil
}

// GetServerChoice reports which control plane the desktop host proxies to.
func (n *NativeAssistant) GetServerChoice(ctx context.Context) (ServerChoice, error) {
	if !n.allowedContext(ctx) {
		return ServerChoice{}, errors.New(errForbiddenCall)
	}
	if n.server == nil {
		return ServerChoice{}, nil
	}
	return n.server.get(), nil
}

// SetServerChoice validates, probes (remote only), persists and switches the proxy target.
func (n *NativeAssistant) SetServerChoice(ctx context.Context, mode, origin string) (ServerChoice, error) {
	if !n.allowedContext(ctx) {
		return ServerChoice{}, errors.New(errForbiddenCall)
	}
	if n.server == nil {
		return ServerChoice{}, errors.New(errUnreachable)
	}
	res, err := n.server.set(ctx, mode, origin)
	if err == nil && n.portBridge != nil {
		n.portBridge.UnbindAll()
		n.portBridge.ClearAuth()
	}
	return res, err
}
