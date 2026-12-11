package main

import (
	"context"
	"fmt"
	"regexp"
	"sync"
)

type DesktopCapabilities struct {
	Host           string `json:"host"`
	APIVersion     int    `json:"apiVersion"`
	Hotkey         string `json:"hotkey"`
	TrayEnabled    bool   `json:"trayEnabled"`
	Locked         bool   `json:"locked"`
	DaemonStatus   string `json:"daemonStatus"`
	LoopbackOrigin string `json:"loopbackOrigin"`
}
type CaptureResult struct {
	Ref string `json:"ref"`
	// LoopbackURL is an authenticated, short-lived-in-memory image URL for the capsule/preview.
	LoopbackURL string `json:"loopbackUrl,omitempty"`
}

var acceleratorPattern = regexp.MustCompile(`^(?i)(CmdOrCtrl|Ctrl|Alt|Shift|Command|Super)(\+[A-Za-z0-9]+)+$`)

func (n *NativeAssistant) GetDesktopCapabilities() DesktopCapabilities {
	n.mu.Lock()
	defer n.mu.Unlock()
	status := "stopped"
	if n.daemon != nil {
		status = n.daemon.Status()
	}
	origin := ""
	if n.bridge != nil {
		origin = n.bridge.origin
	}
	return DesktopCapabilities{Host: "mygo", APIVersion: 1, Hotkey: n.hotkey, TrayEnabled: true, Locked: n.locked, DaemonStatus: status, LoopbackOrigin: origin}
}
func (n *NativeAssistant) ToggleSpotlightOverlay() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.locked {
		return false
	}
	n.spotlight = !n.spotlight
	return n.spotlight
}
func (n *NativeAssistant) SetGlobalHotkey(accelerator string) error {
	if !acceleratorPattern.MatchString(accelerator) {
		return fmt.Errorf("invalid accelerator")
	}
	n.mu.Lock()
	n.hotkey = accelerator
	n.mu.Unlock()
	return nil
}
func (n *NativeAssistant) UpdateTraySummary(needsYouCount, runningCount int, locked bool) string {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.locked = locked
	if locked {
		n.traySummary = "Lares · Locked"
	} else {
		n.traySummary = fmt.Sprintf("Lares · %d needs you · %d running", needsYouCount, runningCount)
	}
	if n.registry != nil {
		n.registry.setLocked(locked)
	}
	if locked && n.portBridge != nil {
		n.portBridge.UnbindAll()
		n.portBridge.ClearAuth()
	}
	return n.traySummary
}
func (n *NativeAssistant) CaptureScreenRegion() (CaptureResult, error) {
	n.mu.Lock()
	locked, provider := n.locked, n.capture
	n.mu.Unlock()
	if locked {
		return CaptureResult{}, fmt.Errorf("423 Locked")
	}
	if provider == nil {
		return CaptureResult{}, fmt.Errorf("capture unavailable")
	}
	data, err := provider()
	if err != nil {
		return CaptureResult{}, err
	}
	if n.registry == nil {
		return CaptureResult{Ref: "pa-local://capture/" + newOpaqueID("")}, nil
	}
	id, err := n.registry.putCapture(data)
	if err != nil {
		return CaptureResult{}, err
	}
	res := CaptureResult{Ref: "pa-local://capture/" + id}
	if n.bridge != nil {
		res.LoopbackURL = n.bridge.origin + "/capture/" + id + "?token=" + n.bridge.token
	}
	return res, nil
}
func (n *NativeAssistant) OnSystemLockChanged(locked bool) {
	n.mu.Lock()
	n.locked = locked
	push := n.setLockState
	n.mu.Unlock()
	if n.registry != nil {
		n.registry.setLocked(locked)
	}
	if push != nil {
		_ = push(locked)
	}
}
func (n *NativeAssistant) allowedContext(ctx context.Context) bool {
	return n.allowed == nil || n.allowed(ctx)
}
func defaultCapture() ([]byte, error) {
	return nil, fmt.Errorf("screen capture unavailable on this host")
}

var _ sync.Locker
