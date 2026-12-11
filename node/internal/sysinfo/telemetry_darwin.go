//go:build darwin

package sysinfo

import (
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"lares/node/internal/proto"
)

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }

func sysctl(name string) string {
	b, err := exec.Command("sysctl", "-n", name).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

var vmRe = regexp.MustCompile(`(?m)^(.+?):\s+(\d+)\.?$`)

// fill is best effort on darwin: fields that cannot be read stay zero/omitted.
func (c *Collector) fill(s *proto.Sample) {
	if l := strings.Trim(sysctl("vm.loadavg"), "{} "); l != "" {
		if f := strings.Fields(l); len(f) > 0 {
			s.Load1, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	if b := sysctl("kern.boottime"); b != "" {
		if m := regexp.MustCompile(`sec = (\d+)`).FindStringSubmatch(b); m != nil {
			sec, _ := strconv.ParseInt(m[1], 10, 64)
			s.UptimeS = time.Now().Unix() - sec
		}
	}
	if memb, _ := strconv.ParseFloat(sysctl("hw.memsize"), 64); memb > 0 {
		if out, err := exec.Command("vm_stat").Output(); err == nil {
			pages := map[string]float64{}
			for _, m := range vmRe.FindAllStringSubmatch(string(out), -1) {
				v, _ := strconv.ParseFloat(m[2], 64)
				pages[m[1]] = v
			}
			ps := 4096.0
			if v, _ := strconv.ParseFloat(sysctl("hw.pagesize"), 64); v > 0 {
				ps = v
			}
			free := (pages["Pages free"] + pages["Pages inactive"] + pages["Pages speculative"]) * ps
			s.MemPct = round1(100 * (memb - free) / memb)
		}
	}
	if s.NCPU > 0 && s.Load1 > 0 { // rough cpu% proxy from load
		p := 100 * s.Load1 / float64(s.NCPU)
		if p > 100 {
			p = 100
		}
		s.CPUPct = round1(p)
	}
	var st syscall.Statfs_t
	if syscall.Statfs("/", &st) == nil && st.Blocks > 0 {
		used := round1(100 * float64(st.Blocks-st.Bavail) / float64(st.Blocks))
		s.DiskPct = &used
	}
}
