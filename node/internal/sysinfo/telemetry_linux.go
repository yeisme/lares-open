//go:build linux

package sysinfo

import (
	"os"
	"strconv"
	"strings"
	"syscall"

	"lares/node/internal/proto"
)

func readCPU() (total, idle uint64, ok bool) {
	b, err := os.ReadFile("/proc/stat")
	if err != nil {
		return
	}
	line := strings.SplitN(string(b), "\n", 2)[0]
	f := strings.Fields(line)
	if len(f) < 5 || f[0] != "cpu" {
		return
	}
	for i, v := range f[1:] {
		n, _ := strconv.ParseUint(v, 10, 64)
		if i < 8 { // exclude guest columns (already in user/nice)
			total += n
		}
		if i == 3 || i == 4 { // idle + iowait
			idle += n
		}
	}
	return total, idle, true
}

func (c *Collector) fill(s *proto.Sample) {
	if t, i, ok := readCPU(); ok {
		if c.havePrev && t > c.prevTotal {
			dt, di := float64(t-c.prevTotal), float64(i-c.prevIdle)
			s.CPUPct = round1(100 * (dt - di) / dt)
		}
		c.prevTotal, c.prevIdle, c.havePrev = t, i, true
	}
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		var total, avail float64
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Fields(l)
			if len(f) < 2 {
				continue
			}
			v, _ := strconv.ParseFloat(f[1], 64)
			switch f[0] {
			case "MemTotal:":
				total = v
			case "MemAvailable:":
				avail = v
			}
		}
		if total > 0 {
			s.MemPct = round1(100 * (total - avail) / total)
		}
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			s.Load1, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	if b, err := os.ReadFile("/proc/uptime"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			u, _ := strconv.ParseFloat(f[0], 64)
			s.UptimeS = int64(u)
		}
	}
	h, _ := os.UserHomeDir()
	var st syscall.Statfs_t
	if h != "" && syscall.Statfs(h, &st) == nil && st.Blocks > 0 {
		used := float64(st.Blocks-st.Bfree) / float64(st.Blocks-st.Bfree+st.Bavail) * 100
		used = round1(used)
		s.DiskPct = &used
	}
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }
