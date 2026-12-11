// Package ports discovers listening TCP ports on the local host without opening any socket.
package ports

import (
	"bufio"
	"context"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"lares/node/internal/proto"
)

func HintForPort(port int, proc string) string {
	low := strings.ToLower(proc)
	switch {
	case port == 5432 || strings.Contains(low, "postgres"):
		return "postgres"
	case port == 6379 || strings.Contains(low, "redis"):
		return "redis"
	case port == 3306 || strings.Contains(low, "mysql") || strings.Contains(low, "mariadbd"):
		return "mysql"
	case port == 80 || port == 443 || port == 3000 || port == 4238 || port == 5173 || port == 8080 || port == 8787 ||
		(port >= 3000 && port <= 3999) || (port >= 4000 && port <= 4999) || (port >= 5170 && port <= 5180) || (port >= 8000 && port <= 8999):
		return "http"
	case strings.Contains(low, "vite") || strings.Contains(low, "next") || strings.Contains(low, "node") || strings.Contains(low, "bun") || strings.Contains(low, "caddy") || strings.Contains(low, "nginx") || strings.Contains(low, "uvicorn"):
		return "http"
	default:
		return "tcp"
	}
}

// List discovers listening TCP ports on the host.
func List(ctx context.Context, includeSystem bool) ([]proto.ListeningPort, error) {
	var raw []proto.ListeningPort
	var err error
	switch runtime.GOOS {
	case "linux":
		raw, err = listLinux()
	case "darwin":
		raw, err = listDarwin(ctx)
	case "windows":
		raw, err = listWindows(ctx)
	default:
		return []proto.ListeningPort{}, nil
	}
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []proto.ListeningPort
	for _, p := range raw {
		if p.Port <= 0 || p.Port > 65535 {
			continue
		}
		if !includeSystem && p.Port < 1024 && p.Port != 80 && p.Port != 443 {
			continue
		}
		key := fmt.Sprintf("%s:%d", p.BindAddr, p.Port)
		if seen[key] {
			continue
		}
		seen[key] = true
		p.ProtocolHint = HintForPort(p.Port, p.ProcessName)
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		pi, pj := out[i].PID > 0, out[j].PID > 0
		if pi != pj {
			return pi
		}
		if out[i].Port != out[j].Port {
			return out[i].Port < out[j].Port
		}
		return out[i].BindAddr < out[j].BindAddr
	})
	if len(out) > 500 {
		out = out[:500]
	}
	return out, nil
}

func listLinux() ([]proto.ListeningPort, error) {
	type sockRow struct {
		addr  string
		port  int
		inode string
	}
	var rows []sockRow
	parseProc := func(path string, v6 bool) {
		f, err := os.Open(path)
		if err != nil {
			return
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Scan() // header
		for sc.Scan() {
			fields := strings.Fields(sc.Text())
			if len(fields) < 10 || fields[3] != "0A" { // 0A == TCP_LISTEN
				continue
			}
			addr, port, ok := decodeProcAddr(fields[1], v6)
			if !ok {
				continue
			}
			rows = append(rows, sockRow{addr: addr, port: port, inode: fields[9]})
		}
	}
	parseProc("/proc/net/tcp", false)
	parseProc("/proc/net/tcp6", true)

	inodes := map[string]bool{}
	for _, r := range rows {
		if r.inode != "" && r.inode != "0" {
			inodes[r.inode] = true
		}
	}
	pidByInode := map[string]int{}
	if len(inodes) > 0 {
		procEnts, _ := os.ReadDir("/proc")
		for _, pe := range procEnts {
			pid, err := strconv.Atoi(pe.Name())
			if err != nil || pid <= 0 {
				continue
			}
			fds, err := os.ReadDir(filepath.Join("/proc", pe.Name(), "fd"))
			if err != nil {
				continue
			}
			for _, fd := range fds {
				link, err := os.Readlink(filepath.Join("/proc", pe.Name(), "fd", fd.Name()))
				if err != nil || !strings.HasPrefix(link, "socket:[") {
					continue
				}
				ino := strings.TrimSuffix(strings.TrimPrefix(link, "socket:["), "]")
				if inodes[ino] {
					pidByInode[ino] = pid
				}
			}
		}
	}

	pidMeta := map[int]struct{ name, cwd string }{}
	readMeta := func(pid int) (string, string) {
		if pid <= 0 {
			return "", ""
		}
		if m, ok := pidMeta[pid]; ok {
			return m.name, m.cwd
		}
		b, _ := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "comm"))
		name := strings.TrimSpace(string(b))
		cwd, _ := os.Readlink(filepath.Join("/proc", strconv.Itoa(pid), "cwd"))
		pidMeta[pid] = struct{ name, cwd string }{name: name, cwd: cwd}
		return name, cwd
	}

	out := make([]proto.ListeningPort, 0, len(rows))
	for _, r := range rows {
		pid := pidByInode[r.inode]
		name, cwd := readMeta(pid)
		out = append(out, proto.ListeningPort{
			Port:        r.port,
			BindAddr:    r.addr,
			PID:         pid,
			ProcessName: name,
			Cwd:         cwd,
		})
	}
	return out, nil
}

func decodeProcAddr(hexAddr string, v6 bool) (string, int, bool) {
	parts := strings.Split(hexAddr, ":")
	if len(parts) != 2 {
		return "", 0, false
	}
	port64, err := strconv.ParseInt(parts[1], 16, 32)
	if err != nil || port64 <= 0 {
		return "", 0, false
	}
	raw, err := hex.DecodeString(parts[0])
	if err != nil {
		return "", 0, false
	}
	if !v6 && len(raw) == 4 {
		ip := net.IPv4(raw[3], raw[2], raw[1], raw[0])
		return ip.String(), int(port64), true
	}
	if v6 && len(raw) == 16 {
		var ip [16]byte
		for w := 0; w < 4; w++ {
			off := w * 4
			ip[off], ip[off+1], ip[off+2], ip[off+3] = raw[off+3], raw[off+2], raw[off+1], raw[off]
		}
		return net.IP(ip[:]).String(), int(port64), true
	}
	return "", 0, false
}

func listDarwin(ctx context.Context) ([]proto.ListeningPort, error) {
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, "lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn").Output()
	if err != nil {
		return []proto.ListeningPort{}, nil
	}
	var list []proto.ListeningPort
	var pid int
	var proc string
	for _, line := range strings.Split(string(out), "\n") {
		if line == "" {
			continue
		}
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(line[1:])
		case 'c':
			proc = line[1:]
		case 'n':
			addr, port := splitHostPort(line[1:])
			if port > 0 {
				list = append(list, proto.ListeningPort{Port: port, BindAddr: addr, PID: pid, ProcessName: proc})
			}
		}
	}
	return list, nil
}

func listWindows(ctx context.Context) ([]proto.ListeningPort, error) {
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, "netstat", "-ano", "-p", "tcp").Output()
	if err != nil {
		return []proto.ListeningPort{}, nil
	}
	var list []proto.ListeningPort
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || !strings.EqualFold(fields[3], "LISTENING") {
			continue
		}
		addr, port := splitHostPort(fields[1])
		pid, _ := strconv.Atoi(fields[4])
		if port > 0 {
			list = append(list, proto.ListeningPort{Port: port, BindAddr: addr, PID: pid})
		}
	}
	return list, nil
}

func splitHostPort(hp string) (string, int) {
	idx := strings.LastIndex(hp, ":")
	if idx < 0 {
		return "", 0
	}
	host := strings.Trim(hp[:idx], "[]")
	if host == "*" {
		host = "0.0.0.0"
	}
	port, _ := strconv.Atoi(hp[idx+1:])
	return host, port
}
