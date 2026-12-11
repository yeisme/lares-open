package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/websocket"
)

const (
	errPortInUse    = "port_in_use"
	errInvalidPort  = "invalid_port"
	errDesktopLock  = "device_locked"
	errInvalidURI   = "invalid_uri"
	errTicketFailed = "ticket_failed"
)

type LocalPortBinding struct {
	ForwardRef string `json:"forward_ref"`
	LocalPort  int    `json:"local_port"`
	LocalAddr  string `json:"local_addr"`
	Active     bool   `json:"active"`
}

type forwardTicketResp struct {
	Ticket   string `json:"ticket"`
	TcpWsURL string `json:"tcp_ws_url"`
}

type bridgeEntry struct {
	forwardRef string
	localPort  int
	ln         net.Listener
	cancel     context.CancelFunc
}

// PortBridge binds 127.0.0.1 TCP ports on the desktop host and pipes connections
// to the Hub's /v1/fleet/forwards/:ref/tcp WebSocket endpoint.
type PortBridge struct {
	originFn func() string
	client   *http.Client

	mu       sync.Mutex
	authHdrs map[string]string
	bindings map[string]*bridgeEntry
}

func newPortBridge(originFn func() string) *PortBridge {
	return &PortBridge{
		originFn: originFn,
		client:   &http.Client{Timeout: 8 * time.Second},
		authHdrs: map[string]string{},
		bindings: map[string]*bridgeEntry{},
	}
}

// CaptureRequestAuth captures in-memory session auth headers seen by the local proxy
// so PortBridge can authenticate ticket requests without exposing tokens to JS arguments.
func (pb *PortBridge) CaptureRequestAuth(r *http.Request) {
	pb.mu.Lock()
	defer pb.mu.Unlock()
	if c := r.Header.Get("Cookie"); c != "" {
		pb.authHdrs["Cookie"] = c
	}
	if a := r.Header.Get("Authorization"); a != "" {
		pb.authHdrs["Authorization"] = a
	}
	if u := r.Header.Get("X-User-Ref"); u != "" {
		pb.authHdrs["X-User-Ref"] = u
	}
}

func (pb *PortBridge) ClearAuth() {
	pb.mu.Lock()
	pb.authHdrs = map[string]string{}
	pb.mu.Unlock()
}

func (pb *PortBridge) authHeadersCopy() map[string]string {
	pb.mu.Lock()
	defer pb.mu.Unlock()
	out := make(map[string]string, len(pb.authHdrs))
	for k, v := range pb.authHdrs {
		out[k] = v
	}
	return out
}

func (pb *PortBridge) Bind(forwardRef string, localPort int) (LocalPortBinding, error) {
	if forwardRef == "" || strings.ContainsAny(forwardRef, "/\\?#") {
		return LocalPortBinding{}, errors.New(errInvalidPort)
	}
	if localPort < 0 || localPort > 65535 {
		return LocalPortBinding{}, errors.New(errInvalidPort)
	}
	pb.Unbind(forwardRef)

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
	if err != nil {
		return LocalPortBinding{}, errors.New(errPortInUse)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port
	ctx, cancel := context.WithCancel(context.Background())
	entry := &bridgeEntry{forwardRef: forwardRef, localPort: actualPort, ln: ln, cancel: cancel}

	pb.mu.Lock()
	pb.bindings[forwardRef] = entry
	pb.mu.Unlock()

	go pb.acceptLoop(ctx, entry)
	return LocalPortBinding{
		ForwardRef: forwardRef,
		LocalPort:  actualPort,
		LocalAddr:  fmt.Sprintf("127.0.0.1:%d", actualPort),
		Active:     true,
	}, nil
}

func (pb *PortBridge) Unbind(forwardRef string) {
	pb.mu.Lock()
	e := pb.bindings[forwardRef]
	delete(pb.bindings, forwardRef)
	pb.mu.Unlock()
	if e != nil {
		e.cancel()
		_ = e.ln.Close()
	}
}

func (pb *PortBridge) UnbindAll() {
	pb.mu.Lock()
	entries := make([]*bridgeEntry, 0, len(pb.bindings))
	for k, e := range pb.bindings {
		entries = append(entries, e)
		delete(pb.bindings, k)
	}
	pb.mu.Unlock()
	for _, e := range entries {
		e.cancel()
		_ = e.ln.Close()
	}
}

func (pb *PortBridge) List() []LocalPortBinding {
	pb.mu.Lock()
	defer pb.mu.Unlock()
	out := make([]LocalPortBinding, 0, len(pb.bindings))
	for _, e := range pb.bindings {
		out = append(out, LocalPortBinding{
			ForwardRef: e.forwardRef,
			LocalPort:  e.localPort,
			LocalAddr:  fmt.Sprintf("127.0.0.1:%d", e.localPort),
			Active:     true,
		})
	}
	return out
}

func (pb *PortBridge) acceptLoop(ctx context.Context, entry *bridgeEntry) {
	for {
		conn, err := entry.ln.Accept()
		if err != nil {
			return
		}
		go pb.pipeConn(ctx, entry.forwardRef, conn)
	}
}

func (pb *PortBridge) fetchTicket(ctx context.Context, forwardRef string) (string, error) {
	origin := strings.TrimRight(pb.originFn(), "/")
	if origin == "" {
		return "", errors.New(errTicketFailed)
	}
	endpoint := origin + "/v1/fleet/forwards/" + url.PathEscape(forwardRef) + "/ticket"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, nil)
	if err != nil {
		return "", err
	}
	for k, v := range pb.authHeadersCopy() {
		req.Header.Set(k, v)
	}
	if req.Header.Get("X-User-Ref") == "" {
		req.Header.Set("X-User-Ref", "yeisme")
	}
	res, err := pb.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("%s: status %d", errTicketFailed, res.StatusCode)
	}
	var body forwardTicketResp
	if err := json.NewDecoder(io.LimitReader(res.Body, 32<<10)).Decode(&body); err != nil || body.Ticket == "" {
		return "", errors.New(errTicketFailed)
	}
	return body.Ticket, nil
}

func (pb *PortBridge) pipeConn(ctx context.Context, forwardRef string, local net.Conn) {
	defer local.Close()
	tctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	ticket, err := pb.fetchTicket(tctx, forwardRef)
	cancel()
	if err != nil {
		return
	}
	origin := strings.TrimRight(pb.originFn(), "/")
	u, err := url.Parse(origin + "/v1/fleet/forwards/" + url.PathEscape(forwardRef) + "/tcp?ticket=" + url.QueryEscape(ticket))
	if err != nil {
		return
	}
	if u.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	cfg, err := websocket.NewConfig(u.String(), origin)
	if err != nil {
		return
	}
	if u.Scheme == "wss" {
		cfg.TlsConfig = &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12}
	}
	if c := pb.authHeadersCopy()["Cookie"]; c != "" {
		cfg.Header.Set("Cookie", c)
	}
	wsConn, err := websocket.DialConfig(cfg)
	if err != nil {
		return
	}
	wsConn.PayloadType = websocket.BinaryFrame
	defer wsConn.Close()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(wsConn, local)
		_ = wsConn.Close()
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(local, wsConn)
		_ = local.Close()
	}()
	wg.Wait()
}

func isAllowedExternalURI(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "vscode", "cursor":
		return true
	case "http":
		return isLoopbackHost(u.Hostname())
	case "https":
		return u.Hostname() != ""
	default:
		return false
	}
}

func launchExternalURI(raw string) error {
	if !isAllowedExternalURI(raw) {
		return errors.New(errInvalidURI)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", raw)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", raw)
	default:
		cmd = exec.Command("xdg-open", raw)
	}
	return cmd.Start()
}

// NativeAssistant bindings for local port forwarding & IDE launch.

func (n *NativeAssistant) BindForwardPort(ctx context.Context, forwardRef string, localPort int) (LocalPortBinding, error) {
	if !n.allowedContext(ctx) {
		return LocalPortBinding{}, errors.New(errForbiddenCall)
	}
	n.mu.Lock()
	locked, pb := n.locked, n.portBridge
	n.mu.Unlock()
	if locked {
		return LocalPortBinding{}, errors.New(errDesktopLock)
	}
	if pb == nil {
		return LocalPortBinding{}, errors.New("port bridge unavailable")
	}
	return pb.Bind(forwardRef, localPort)
}

func (n *NativeAssistant) UnbindForwardPort(ctx context.Context, forwardRef string) error {
	if !n.allowedContext(ctx) {
		return errors.New(errForbiddenCall)
	}
	if n.portBridge != nil {
		n.portBridge.Unbind(forwardRef)
	}
	return nil
}

func (n *NativeAssistant) ListLocalBindings(ctx context.Context) ([]LocalPortBinding, error) {
	if !n.allowedContext(ctx) {
		return nil, errors.New(errForbiddenCall)
	}
	if n.portBridge == nil {
		return []LocalPortBinding{}, nil
	}
	return n.portBridge.List(), nil
}

func (n *NativeAssistant) OpenInLocalIde(ctx context.Context, uri string) error {
	if !n.allowedContext(ctx) {
		return errors.New(errForbiddenCall)
	}
	if n.openURI != nil {
		if !isAllowedExternalURI(uri) {
			return errors.New(errInvalidURI)
		}
		return n.openURI(uri)
	}
	return launchExternalURI(uri)
}
