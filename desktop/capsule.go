package main

import (
	"context"
	"fmt"
	"strings"

	"github.com/egoist/mygo"
)

// Capsule geometry and routing. The capsule is a second, tiny always-on-top window that loads the
// static capsule.html staged next to the main renderer; it is never an independent product shell.
const (
	capsuleWidth        = 360
	capsuleHeight       = 64
	capsulePath         = "/capsule.html"
	defaultCapsuleKey   = "CmdOrCtrl+Shift+J"
	maxCaptures         = 8
	maxCaptureBytes     = 16 << 20
	capsuleAlwaysOnEnv  = "PA_CAPSULE_ALWAYS"
	capsuleHotkeyEnvVar = "PA_CAPSULE_HOTKEY"
)

// CapsuleApprovalBadge summarizes pending Steward/Hard-Stop approvals for the capsule header.
type CapsuleApprovalBadge struct {
	PendingCount      int    `json:"pendingCount"`
	StewardCount      int    `json:"stewardCount"`
	HardStopCount     int    `json:"hardStopCount"`
	UrgentTitle       string `json:"urgentTitle,omitempty"`
	UrgentKind        string `json:"urgentKind,omitempty"`
	ReconcileRequired bool   `json:"reconcileRequired,omitempty"`
	Label             string `json:"label"`
}

// CapsuleDispatchHandoff records a quick dispatch handoff from the capsule to the main window.
type CapsuleDispatchHandoff struct {
	TargetRoute string `json:"targetRoute"`
	Reason      string `json:"reason"`
	ItemRef     string `json:"itemRef,omitempty"`
	Prompt      string `json:"prompt,omitempty"`
}

// CapsuleSpec is the JSON-safe description the capsule page reads at startup.
type CapsuleSpec struct {
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	Hotkey      string `json:"hotkey"`
	AlwaysShown bool   `json:"alwaysShown"`
	Visible     bool   `json:"visible"`
	// Locked means the page must render every avatar and summary as redacted and disable capture.
	Locked         bool                    `json:"locked"`
	ApprovalBadge  CapsuleApprovalBadge    `json:"approvalBadge"`
	PendingHandoff *CapsuleDispatchHandoff `json:"pendingHandoff,omitempty"`
}

func redactedApprovalBadge() CapsuleApprovalBadge {
	return CapsuleApprovalBadge{Label: "已保护（锁屏）"}
}

func normalizeApprovalBadge(stewardCount, hardStopCount int, urgentKind, urgentTitle string, reconcileRequired bool) CapsuleApprovalBadge {
	if stewardCount < 0 {
		stewardCount = 0
	}
	if hardStopCount < 0 {
		hardStopCount = 0
	}
	kind := strings.TrimSpace(urgentKind)
	switch kind {
	case "reconcile", "hard_stop", "steward", "approval", "":
	default:
		kind = "approval"
	}
	title := truncateRunes(strings.TrimSpace(urgentTitle), 80)
	pending := stewardCount + hardStopCount
	label := "暂无待批"
	switch {
	case reconcileRequired:
		label = "待对账"
		if kind == "" {
			kind = "reconcile"
		}
	case hardStopCount > 0:
		label = fmt.Sprintf("%d 项 Hard-Stop 待批", hardStopCount)
		if kind == "" {
			kind = "hard_stop"
		}
	case stewardCount > 0:
		label = fmt.Sprintf("%d 项管家提案待批", stewardCount)
		if kind == "" {
			kind = "steward"
		}
	}
	return CapsuleApprovalBadge{
		PendingCount:      pending,
		StewardCount:      stewardCount,
		HardStopCount:     hardStopCount,
		UrgentTitle:       title,
		UrgentKind:        kind,
		ReconcileRequired: reconcileRequired,
		Label:             label,
	}
}

func sanitizeCapsuleRoute(route string) (string, error) {
	r := strings.TrimSpace(route)
	if r == "" {
		return "/inbox", nil
	}
	if !strings.HasPrefix(r, "/") || strings.HasPrefix(r, "//") || strings.ContainsAny(r, "\\\r\n\x00") {
		return "", fmt.Errorf("invalid dispatch route")
	}
	return r, nil
}

func capsuleURL() string { return appOrigin + capsulePath }

// capsuleWindowOptions is pure so it can be asserted without a running MyGo runtime.
func capsuleWindowOptions() mygo.WindowOptions {
	return mygo.WindowOptions{
		Title: "Lares Capsule", URL: capsuleURL(),
		Width: capsuleWidth, Height: capsuleHeight, UseContentSize: true,
		MinWidth: capsuleWidth, MinHeight: capsuleHeight, MaxWidth: capsuleWidth, MaxHeight: capsuleHeight,
		Hidden: true, Frameless: true, AlwaysOnTop: true, SkipTaskbar: true,
		DisableResize: true, DisableMaximize: true, DisableFullScreen: true,
		Page: mygo.PageOptions{DevTools: mygo.DevToolsDisabled},
	}
}

func capsuleHotkey(getenv func(string) string) string {
	if v := strings.TrimSpace(getenv(capsuleHotkeyEnvVar)); v != "" && acceleratorPattern.MatchString(v) {
		return v
	}
	return defaultCapsuleKey
}

func capsuleAlwaysShown(getenv func(string) string) bool { return getenv(capsuleAlwaysOnEnv) == "1" }

// GetCapsuleSpec is bound for the capsule page. Untrusted callers get nothing.
func (n *NativeAssistant) GetCapsuleSpec(ctx context.Context) (CapsuleSpec, error) {
	if !n.allowedContext(ctx) {
		return CapsuleSpec{}, fmt.Errorf("untrusted caller")
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	spec := CapsuleSpec{
		Width:       capsuleWidth,
		Height:      capsuleHeight,
		Hotkey:      n.capsuleKey,
		AlwaysShown: n.capsuleAlways,
		Visible:     n.capsuleVisible,
		Locked:      n.locked,
	}
	if n.locked {
		spec.ApprovalBadge = redactedApprovalBadge()
		return spec, nil
	}
	if n.capsuleBadge.Label == "" {
		spec.ApprovalBadge = normalizeApprovalBadge(0, 0, "", "", false)
	} else {
		spec.ApprovalBadge = n.capsuleBadge
	}
	if n.capsuleHandoff != nil {
		cp := *n.capsuleHandoff
		spec.PendingHandoff = &cp
	}
	return spec, nil
}

// UpdateCapsuleApprovalState updates the capsule's pending Steward / Hard-Stop approval badge.
// When the device is locked, it returns a redacted badge without leaking pending titles or counts.
func (n *NativeAssistant) UpdateCapsuleApprovalState(ctx context.Context, stewardCount, hardStopCount int, urgentKind, urgentTitle string, reconcileRequired bool) (CapsuleApprovalBadge, error) {
	if !n.allowedContext(ctx) {
		return CapsuleApprovalBadge{}, fmt.Errorf("untrusted caller")
	}
	badge := normalizeApprovalBadge(stewardCount, hardStopCount, urgentKind, urgentTitle, reconcileRequired)
	n.mu.Lock()
	n.capsuleBadge = badge
	locked := n.locked
	n.mu.Unlock()
	if locked {
		return redactedApprovalBadge(), nil
	}
	return badge, nil
}

// QuickDispatchHandoff records a structured handoff (e.g. pending Hard-Stop/Steward approval or quick dispatch)
// and brings the main window forward. Fails closed with 423 Locked when the device is locked.
func (n *NativeAssistant) QuickDispatchHandoff(ctx context.Context, handoff CapsuleDispatchHandoff) (CapsuleDispatchHandoff, error) {
	if !n.allowedContext(ctx) {
		return CapsuleDispatchHandoff{}, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return CapsuleDispatchHandoff{}, errBridgeLocked
	}
	route, err := sanitizeCapsuleRoute(handoff.TargetRoute)
	if err != nil {
		return CapsuleDispatchHandoff{}, err
	}
	clean := CapsuleDispatchHandoff{
		TargetRoute: route,
		Reason:      truncateRunes(strings.TrimSpace(handoff.Reason), 64),
		ItemRef:     truncateRunes(strings.TrimSpace(handoff.ItemRef), 120),
		Prompt:      truncateRunes(strings.TrimSpace(handoff.Prompt), 500),
	}
	if clean.Reason == "" {
		clean.Reason = "quick_dispatch"
	}
	n.mu.Lock()
	open := n.openMain
	onHandoff := n.onDispatchHandoff
	if open == nil && onHandoff == nil {
		n.mu.Unlock()
		return CapsuleDispatchHandoff{}, fmt.Errorf("main window unavailable")
	}
	n.capsuleHandoff = &clean
	n.mu.Unlock()
	if onHandoff != nil {
		onHandoff(clean)
	}
	if open != nil {
		open()
	}
	return clean, nil
}

// ConsumeDispatchHandoff reads and clears the latest quick dispatch handoff for the main window.
func (n *NativeAssistant) ConsumeDispatchHandoff(ctx context.Context) (*CapsuleDispatchHandoff, error) {
	if !n.allowedContext(ctx) {
		return nil, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return nil, errBridgeLocked
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.capsuleHandoff == nil {
		return nil, nil
	}
	cp := *n.capsuleHandoff
	n.capsuleHandoff = nil
	return &cp, nil
}

// ToggleCapsule shows or hides the capsule. It stays available while locked because the page itself
// renders redacted content; hiding it would make the lock state invisible.
func (n *NativeAssistant) ToggleCapsule(ctx context.Context) (bool, error) {
	if !n.allowedContext(ctx) {
		return false, fmt.Errorf("untrusted caller")
	}
	return n.toggleCapsule(), nil
}

func (n *NativeAssistant) toggleCapsule() bool {
	n.mu.Lock()
	n.capsuleVisible = !n.capsuleVisible
	v, show := n.capsuleVisible, n.showCapsule
	n.mu.Unlock()
	if show != nil {
		show(v)
	}
	return v
}

// OpenMainWindow lets the capsule hand a Tier 2 item to the full window instead of approving inline.
func (n *NativeAssistant) OpenMainWindow(ctx context.Context) (bool, error) {
	if !n.allowedContext(ctx) {
		return false, fmt.Errorf("untrusted caller")
	}
	n.mu.Lock()
	open := n.openMain
	n.mu.Unlock()
	if open == nil {
		return false, fmt.Errorf("main window unavailable")
	}
	open()
	return true, nil
}

func (r *localRegistry) putCapture(data []byte) (string, error) {
	if len(data) == 0 || len(data) > maxCaptureBytes {
		return "", fmt.Errorf("capture size out of range")
	}
	id := "pa_cap_" + newOpaqueID("")
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.locked {
		return "", fmt.Errorf("423 Locked")
	}
	if r.captures == nil {
		r.captures = make(map[string][]byte)
	}
	r.captures[id] = append([]byte(nil), data...)
	r.captureOrder = append(r.captureOrder, id)
	for len(r.captureOrder) > maxCaptures {
		delete(r.captures, r.captureOrder[0])
		r.captureOrder = r.captureOrder[1:]
	}
	return id, nil
}

func (r *localRegistry) getCapture(id string) ([]byte, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.locked {
		return nil, false
	}
	d, ok := r.captures[id]
	return d, ok
}
