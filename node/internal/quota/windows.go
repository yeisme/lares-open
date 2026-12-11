package quota

import (
	"encoding/json"
	"time"

	"lares/node/internal/proto"
)

// Only decode provider measurement fields. Prompts, model IDs, account
// identifiers and credentials never become part of a QuotaWindow.
type limit struct {
	UsedPercent    *float64        `json:"used_percent"`
	UsedPercentage *float64        `json:"used_percentage"`
	Utilization    *float64        `json:"utilization"`
	WindowMinutes  *float64        `json:"window_minutes"`
	ResetsAt       json.RawMessage `json:"resets_at"`
	ResetsInSecs   *int64          `json:"resets_in_seconds"`
}
type limits struct {
	Primary   *limit `json:"primary"`
	Secondary *limit `json:"secondary"`
	FiveHour  *limit `json:"five_hour"`
	SevenDay  *limit `json:"seven_day"`
	Daily     *limit `json:"daily"`
	Monthly   *limit `json:"monthly"`
}

type bucket struct {
	RemainingFraction *float64 `json:"remainingFraction"`
	ResetTime         string   `json:"resetTime"`
}

// A quota recorder can also persist an explicit list of measured windows.
type recordedWindow struct {
	Kind      string          `json:"kind"`
	UsedPct   *float64        `json:"used_pct"`
	Remaining *float64        `json:"remaining"`
	Limit     *float64        `json:"limit"`
	ResetsAt  json.RawMessage `json:"resets_at"`
	Source    string          `json:"source"`
}

type snapshot struct {
	limits
	RateLimits *limits          `json:"rate_limits"`
	Buckets    []bucket         `json:"buckets"`
	Windows    []recordedWindow `json:"windows"`
}

func parseRecord(b []byte, cli string) []proto.QuotaWindow {
	var rec struct {
		snapshot
		Payload       snapshot `json:"payload"`
		Timestamp     string   `json:"timestamp"`
		Type          string   `json:"type"`
		CustomType    string   `json:"customType"`
		Data          snapshot `json:"data"`
		RateLimitInfo struct {
			Type        string          `json:"rateLimitType"`
			Utilization *float64        `json:"utilization"`
			ResetsAt    json.RawMessage `json:"resetsAt"`
		} `json:"rate_limit_info"`
	}
	if json.Unmarshal(b, &rec) != nil {
		return nil
	}
	s := rec.snapshot
	if rec.Payload.RateLimits != nil {
		s = rec.Payload
	} else if cli == "pi" && rec.Type == "custom" && (rec.CustomType == "quota" || rec.CustomType == "rate_limits") {
		s = rec.Data
	}
	if len(s.Windows) > 0 {
		var windows []proto.QuotaWindow
		for _, w := range s.Windows {
			if w.Source != "" && w.Source != "measured" {
				continue
			}
			switch w.Kind {
			case "burst_5h", "daily", "weekly", "monthly", "credits":
			default:
				continue
			}
			pct := w.UsedPct
			if pct == nil && w.Limit != nil && *w.Limit > 0 && w.Remaining != nil && *w.Remaining >= 0 && *w.Remaining <= *w.Limit {
				used := 100 * (1 - *w.Remaining / *w.Limit)
				pct = &used
			}
			if pct != nil && *pct >= 0 && *pct <= 100 {
				windows = append(windows, window(w.Kind, *pct, resetTime(w.ResetsAt)))
			}
		}
		return windows
	}
	if cli == "gemini" && len(s.Buckets) > 0 {
		var windows []proto.QuotaWindow
		for _, b := range s.Buckets {
			if b.RemainingFraction == nil || *b.RemainingFraction < 0 || *b.RemainingFraction > 1 {
				continue
			}
			used := (1 - *b.RemainingFraction) * 100
			reset, _ := time.Parse(time.RFC3339, b.ResetTime)
			windows = append(windows, window("daily", used, reset))
		}
		return windows
	}
	l := s.limits
	if s.RateLimits != nil {
		l = *s.RateLimits
	}
	// Claude SDK rate_limit_event utilization is a fraction. OAuth usage
	// snapshots' five_hour / seven_day utilization is already a percentage.
	if r := rec.RateLimitInfo; cli == "claude" && rec.Type == "rate_limit_event" && r.Utilization != nil && *r.Utilization >= 0 && *r.Utilization <= 1 {
		pct := *r.Utilization * 100
		lm := &limit{UsedPercent: &pct, ResetsAt: r.ResetsAt}
		switch r.Type {
		case "five_hour":
			l.FiveHour = lm
		case "seven_day":
			l.SevenDay = lm
		}
	}
	base, _ := time.Parse(time.RFC3339, rec.Timestamp)
	var windows []proto.QuotaWindow
	for _, pair := range []struct {
		kind string
		lm   *limit
	}{{"", l.Primary}, {"", l.Secondary}, {"burst_5h", l.FiveHour}, {"weekly", l.SevenDay}, {"daily", l.Daily}, {"monthly", l.Monthly}} {
		lm := pair.lm
		if lm == nil {
			continue
		}
		pct := lm.UsedPercent
		if pct == nil {
			pct = lm.UsedPercentage
		}
		if pct == nil {
			pct = lm.Utilization
		}
		if pct == nil || *pct < 0 || *pct > 100 {
			continue
		}
		kind := pair.kind
		if kind == "" {
			kind = kindOf(lm.WindowMinutes)
		}
		reset := resetTime(lm.ResetsAt)
		if reset.IsZero() && lm.ResetsInSecs != nil && *lm.ResetsInSecs >= 0 && *lm.ResetsInSecs <= 366*24*3600 && !base.IsZero() {
			reset = base.Add(time.Duration(*lm.ResetsInSecs) * time.Second)
		}
		windows = append(windows, window(kind, *pct, reset))
	}
	return windows
}

func resetTime(raw json.RawMessage) time.Time {
	var epoch float64
	if json.Unmarshal(raw, &epoch) == nil && epoch > 0 && epoch <= 253402300799 {
		return time.Unix(int64(epoch), 0)
	}
	var iso string
	if json.Unmarshal(raw, &iso) == nil {
		t, _ := time.Parse(time.RFC3339, iso)
		return t
	}
	return time.Time{}
}

func window(kind string, pct float64, reset time.Time) proto.QuotaWindow {
	w := proto.QuotaWindow{Kind: kind, UsedPct: &pct, Source: "measured"}
	if !reset.IsZero() {
		w.ResetsAt = reset.UTC().Format(time.RFC3339)
	}
	return w
}

func kindOf(minutes *float64) string {
	if minutes == nil {
		return "daily"
	}
	switch m := *minutes; {
	case m <= 360:
		return "burst_5h"
	case m <= 1500:
		return "daily"
	case m <= 10140:
		return "weekly"
	default:
		return "monthly"
	}
}
