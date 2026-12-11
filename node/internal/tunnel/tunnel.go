// Package tunnel implements flow-controlled multiplexed TCP channels over lares.node.v1 stdio.
package tunnel

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"lares/node/internal/proto"
)

const (
	ChunkBytes  = 32 << 10  // 32 KiB per tunnel.data frame
	WindowBytes = 512 << 10 // 512 KiB per-channel unacked window
)

type Emitter interface {
	EmitTunnelData(channelID, dataB64 string)
	EmitTunnelClose(channelID, reason string)
}

type channel struct {
	id     string
	conn   net.Conn
	cancel context.CancelFunc

	mu       sync.Mutex
	inFlight int
	closed   bool
	cond     *sync.Cond
}

type Manager struct {
	emit Emitter
	mu   sync.Mutex
	chs  map[string]*channel
}

func NewManager(emit Emitter) *Manager {
	return &Manager{emit: emit, chs: map[string]*channel{}}
}

// TargetAllowed verifies host is loopback by default or explicitly permitted via LARES_NODE_TUNNEL_ALLOW_HOSTS.
func TargetAllowed(host string) bool {
	h := strings.TrimSpace(strings.Trim(host, "[]"))
	if h == "" {
		return false
	}
	if strings.EqualFold(h, "localhost") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	allow := strings.TrimSpace(os.Getenv("LARES_NODE_TUNNEL_ALLOW_HOSTS"))
	if allow == "" {
		return false
	}
	for _, item := range strings.Split(allow, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if strings.EqualFold(item, h) {
			return true
		}
		if _, cidr, err := net.ParseCIDR(item); err == nil {
			if ip := net.ParseIP(h); ip != nil && cidr.Contains(ip) {
				return true
			}
		}
	}
	return false
}

func (m *Manager) Open(ctx context.Context, channelID, host string, port int) error {
	if channelID == "" || port <= 0 || port > 65535 {
		return proto.Errf(proto.CodeInvalidArgument, "valid channel_id and target_port are required")
	}
	if host == "" {
		host = "127.0.0.1"
	}
	if !TargetAllowed(host) {
		return proto.Errf(proto.CodeForbidden, "tunnel target host is not allowed: "+host)
	}
	m.mu.Lock()
	if _, exists := m.chs[channelID]; exists {
		m.mu.Unlock()
		return proto.Errf(proto.CodeBusy, "channel already open")
	}
	m.mu.Unlock()

	dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var dialer net.Dialer
	conn, err := dialer.DialContext(dctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return proto.Errf(proto.CodeConnectionRefused, fmt.Sprintf("dial %s:%d: %v", host, port, err))
	}

	rctx, rcancel := context.WithCancel(context.Background())
	ch := &channel{id: channelID, conn: conn, cancel: rcancel}
	ch.cond = sync.NewCond(&ch.mu)

	m.mu.Lock()
	if _, exists := m.chs[channelID]; exists {
		m.mu.Unlock()
		rcancel()
		_ = conn.Close()
		return proto.Errf(proto.CodeBusy, "channel already open")
	}
	m.chs[channelID] = ch
	m.mu.Unlock()

	go m.readLoop(rctx, ch)
	return nil
}

func (m *Manager) readLoop(ctx context.Context, ch *channel) {
	buf := make([]byte, ChunkBytes)
	reason := "eof"
	defer func() {
		m.Close(ch.id, "")
		m.emit.EmitTunnelClose(ch.id, reason)
	}()
	for {
		if ctx.Err() != nil {
			reason = "closed"
			return
		}
		n, err := ch.conn.Read(buf)
		if n > 0 {
			ch.mu.Lock()
			for !ch.closed && ch.inFlight >= WindowBytes {
				ch.cond.Wait()
			}
			if ch.closed {
				ch.mu.Unlock()
				reason = "closed"
				return
			}
			ch.inFlight += n
			ch.mu.Unlock()
			m.emit.EmitTunnelData(ch.id, base64.StdEncoding.EncodeToString(buf[:n]))
		}
		if err != nil {
			if err != io.EOF {
				reason = err.Error()
			}
			return
		}
	}
}

func (m *Manager) Write(channelID, dataB64 string) error {
	m.mu.Lock()
	ch := m.chs[channelID]
	m.mu.Unlock()
	if ch == nil {
		return proto.Errf(proto.CodeNotFound, "channel not found")
	}
	raw, err := base64.StdEncoding.DecodeString(dataB64)
	if err != nil {
		return proto.Errf(proto.CodeInvalidArgument, "invalid base64 payload")
	}
	if len(raw) == 0 {
		return nil
	}
	if _, err := ch.conn.Write(raw); err != nil {
		m.Close(channelID, "")
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	return nil
}

func (m *Manager) Ack(channelID string, bytes int) {
	if bytes <= 0 {
		return
	}
	m.mu.Lock()
	ch := m.chs[channelID]
	m.mu.Unlock()
	if ch == nil {
		return
	}
	ch.mu.Lock()
	ch.inFlight -= bytes
	if ch.inFlight < 0 {
		ch.inFlight = 0
	}
	ch.cond.Broadcast()
	ch.mu.Unlock()
}

func (m *Manager) Close(channelID, _ string) {
	m.mu.Lock()
	ch := m.chs[channelID]
	delete(m.chs, channelID)
	m.mu.Unlock()
	if ch == nil {
		return
	}
	ch.mu.Lock()
	ch.closed = true
	ch.cond.Broadcast()
	ch.mu.Unlock()
	ch.cancel()
	_ = ch.conn.Close()
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.chs))
	for id := range m.chs {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.Close(id, "shutdown")
	}
}
