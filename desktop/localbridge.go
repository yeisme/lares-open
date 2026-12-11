package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

var (
	errBridgeLocked         = errors.New("423 Locked")
	errSensitivePathBlocked = errors.New("sensitive_path_blocked")
)

type LocalAsset struct {
	Ref         string `json:"ref"`
	Name        string `json:"name"`
	MIME        string `json:"mime"`
	SizeBytes   int64  `json:"sizeBytes"`
	LoopbackURL string `json:"loopbackUrl"`
}
type localAsset struct {
	LocalAsset
	path string
}

// WorkspaceGrant is the JSON-safe read-only workspace directory grant returned to WebView.
// It NEVER includes the raw host filesystem path.
type WorkspaceGrant struct {
	GrantToken   string `json:"grant_token"`
	DisplayLabel string `json:"display_label"`
	AccessMode   string `json:"access_mode"`
	GrantedAt    string `json:"granted_at"`
	RevokedAt    string `json:"revoked_at,omitempty"`
	LoopbackURL  string `json:"loopback_url,omitempty"`
}

type workspaceGrant struct {
	WorkspaceGrant
	rootPath string
}

// WorkspaceEntry is a single read-only entry inside a granted workspace directory.
type WorkspaceEntry struct {
	Name      string `json:"name"`
	RelPath   string `json:"rel_path"`
	IsDir     bool   `json:"is_dir"`
	SizeBytes int64  `json:"size_bytes"`
}

// WorkspaceListResponse is returned by GET /workspace/<token> on the local bridge.
type WorkspaceListResponse struct {
	GrantToken           string           `json:"grant_token"`
	DisplayLabel         string           `json:"display_label"`
	AccessMode           string           `json:"access_mode"`
	Entries              []WorkspaceEntry `json:"entries"`
	RedactedSkippedCount int              `json:"redacted_skipped_count"`
}

// WorkspaceFileMeta is the JSON-safe read-only metadata returned by
// GET /workspace/<token>/<relPath>?meta=1 on the local bridge.
// It NEVER includes the raw host filesystem path.
type WorkspaceFileMeta struct {
	GrantToken string `json:"grant_token"`
	RelPath    string `json:"rel_path"`
	Name       string `json:"name"`
	MIME       string `json:"mime"`
	SizeBytes  int64  `json:"size_bytes"`
	Width      int    `json:"width,omitempty"`
	Height     int    `json:"height,omitempty"`
	ModifiedAt string `json:"modified_at,omitempty"`
}

var sensitivePathPatterns = []string{
	".ssh/",
	".env*",
	"*.pem",
	"*.key",
	".gnupg/",
	".aws/credentials",
	".kube/config",
	"Keychains/",
	"id_rsa",
	"id_ed25519",
}

// isSensitivePath checks whether a relative or absolute path hits the hard-enforced sensitive denylist.
func isSensitivePath(raw string) bool {
	normalized := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	normalized = strings.TrimLeft(normalized, "/")
	if normalized == "" {
		return false
	}
	lowerPath := strings.ToLower(normalized)
	rawSegments := strings.Split(normalized, "/")
	segments := make([]string, 0, len(rawSegments))
	for _, seg := range rawSegments {
		if seg != "" {
			segments = append(segments, strings.ToLower(seg))
		}
	}
	for _, pat := range sensitivePathPatterns {
		lp := strings.ToLower(pat)
		switch {
		case strings.HasSuffix(lp, "/"):
			dirName := strings.TrimSuffix(lp, "/")
			for _, seg := range segments {
				if seg == dirName {
					return true
				}
			}
		case strings.Contains(lp, "/"):
			if lowerPath == lp || strings.HasSuffix(lowerPath, "/"+lp) || strings.Contains(lowerPath, "/"+lp+"/") {
				return true
			}
		case strings.HasPrefix(lp, "*") && strings.HasSuffix(lp, "*") && len(lp) > 2:
			mid := lp[1 : len(lp)-1]
			for _, seg := range segments {
				if strings.Contains(seg, mid) {
					return true
				}
			}
		case strings.HasPrefix(lp, "*"):
			suffix := strings.TrimPrefix(lp, "*")
			for _, seg := range segments {
				if strings.HasSuffix(seg, suffix) {
					return true
				}
			}
		case strings.HasSuffix(lp, "*"):
			prefix := strings.TrimSuffix(lp, "*")
			for _, seg := range segments {
				if strings.HasPrefix(seg, prefix) {
					return true
				}
			}
		default:
			for _, seg := range segments {
				if seg == lp {
					return true
				}
			}
		}
	}
	return false
}

func truncateRunes(s string, max int) string {
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max])
}

type localRegistry struct {
	mu           sync.RWMutex
	assets       map[string]localAsset
	workspaces   map[string]workspaceGrant
	captures     map[string][]byte
	captureOrder []string
	locked       bool
}

func newLocalRegistry() *localRegistry {
	return &localRegistry{
		assets:     make(map[string]localAsset),
		workspaces: make(map[string]workspaceGrant),
	}
}
func newOpaqueID(prefix string) string {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		return prefix + "fallback"
	}
	return prefix + hex.EncodeToString(b)
}
func (r *localRegistry) register(path string) (LocalAsset, error) {
	if r.isLocked() {
		return LocalAsset{}, errBridgeLocked
	}
	if isSensitivePath(path) {
		return LocalAsset{}, errSensitivePathBlocked
	}
	st, err := os.Stat(path)
	if err != nil || !st.Mode().IsRegular() {
		return LocalAsset{}, fmt.Errorf("file unavailable")
	}
	name := filepath.Base(path)
	ext := strings.ToLower(filepath.Ext(name))
	mt := mime.TypeByExtension(ext)
	if mt == "" {
		f, e := os.Open(path)
		if e == nil {
			defer f.Close()
			buf := make([]byte, 512)
			n, _ := f.Read(buf)
			mt = http.DetectContentType(buf[:n])
		}
	}
	if !allowedLocalMIME(mt) {
		return LocalAsset{}, fmt.Errorf("unsupported media type")
	}
	id := "pa_file_" + newOpaqueID("")
	asset := localAsset{LocalAsset: LocalAsset{Ref: "pa-local://file/" + id, Name: name, MIME: mt, SizeBytes: st.Size()}, path: path}
	r.mu.Lock()
	r.assets[id] = asset
	r.mu.Unlock()
	return asset.LocalAsset, nil
}
func (r *localRegistry) get(id string) (localAsset, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	a, ok := r.assets[id]
	return a, ok && !r.locked
}
func (r *localRegistry) setLocked(v bool) {
	r.mu.Lock()
	r.locked = v
	if v {
		// Locking drops in-memory screenshots so nothing private outlives the unlocked session.
		r.captures, r.captureOrder = nil, nil
	}
	r.mu.Unlock()
}
func (r *localRegistry) isLocked() bool { r.mu.RLock(); defer r.mu.RUnlock(); return r.locked }

func (r *localRegistry) grantWorkspace(dirPath string) (WorkspaceGrant, error) {
	if r.isLocked() {
		return WorkspaceGrant{}, errBridgeLocked
	}
	cleaned := filepath.Clean(strings.TrimSpace(dirPath))
	if cleaned == "" || cleaned == "." {
		return WorkspaceGrant{}, fmt.Errorf("workspace directory unavailable")
	}
	if isSensitivePath(cleaned) {
		return WorkspaceGrant{}, errSensitivePathBlocked
	}
	resolved, err := filepath.EvalSymlinks(cleaned)
	if err != nil {
		return WorkspaceGrant{}, fmt.Errorf("workspace directory unavailable")
	}
	if isSensitivePath(resolved) {
		return WorkspaceGrant{}, errSensitivePathBlocked
	}
	st, err := os.Stat(resolved)
	if err != nil || !st.IsDir() {
		return WorkspaceGrant{}, fmt.Errorf("workspace directory unavailable")
	}
	label := strings.TrimSpace(filepath.Base(cleaned))
	if label == "" || label == "." || label == string(os.PathSeparator) {
		label = "workspace"
	}
	label = truncateRunes(label, 120)
	token := "pa_ws_" + newOpaqueID("")
	grant := workspaceGrant{
		WorkspaceGrant: WorkspaceGrant{
			GrantToken:   token,
			DisplayLabel: label,
			AccessMode:   "readonly",
			GrantedAt:    time.Now().UTC().Format(time.RFC3339),
		},
		rootPath: resolved,
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.locked {
		return WorkspaceGrant{}, errBridgeLocked
	}
	if r.workspaces == nil {
		r.workspaces = make(map[string]workspaceGrant)
	}
	r.workspaces[token] = grant
	return grant.WorkspaceGrant, nil
}

func (r *localRegistry) getWorkspace(token string) (workspaceGrant, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.locked {
		return workspaceGrant{}, false
	}
	g, ok := r.workspaces[token]
	return g, ok && g.RevokedAt == ""
}

func (r *localRegistry) listWorkspaces() ([]WorkspaceGrant, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.locked {
		return nil, errBridgeLocked
	}
	out := make([]WorkspaceGrant, 0, len(r.workspaces))
	for _, g := range r.workspaces {
		if g.RevokedAt == "" {
			out = append(out, g.WorkspaceGrant)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].GrantedAt < out[j].GrantedAt })
	return out, nil
}

func (r *localRegistry) revokeWorkspace(token string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	g, ok := r.workspaces[token]
	if !ok || g.RevokedAt != "" {
		return false
	}
	g.RevokedAt = time.Now().UTC().Format(time.RFC3339)
	r.workspaces[token] = g
	return true
}

func sanitizeWorkspaceRelPath(rel string) (string, error) {
	if strings.ContainsAny(rel, "\\\x00") {
		return "", fmt.Errorf("invalid path")
	}
	trimmed := strings.TrimPrefix(strings.TrimSpace(rel), "/")
	if trimmed == "" || trimmed == "." {
		return "", nil
	}
	for _, seg := range strings.Split(trimmed, "/") {
		if seg == ".." {
			return "", fmt.Errorf("invalid path")
		}
	}
	cleaned := filepath.ToSlash(filepath.Clean(trimmed))
	if cleaned == "." || cleaned == "" {
		return "", nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") || filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("invalid path")
	}
	if isSensitivePath(cleaned) {
		return "", errSensitivePathBlocked
	}
	return cleaned, nil
}

func resolveWithinRoot(rootPath, relSlash string) (string, error) {
	target := rootPath
	if relSlash != "" {
		target = filepath.Join(rootPath, filepath.FromSlash(relSlash))
	}
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", err
	}
	relFromRoot, err := filepath.Rel(rootPath, resolved)
	if err != nil || relFromRoot == ".." || strings.HasPrefix(relFromRoot, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("path escapes workspace")
	}
	if relFromRoot != "." && isSensitivePath(filepath.ToSlash(relFromRoot)) {
		return "", errSensitivePathBlocked
	}
	return resolved, nil
}

func (r *localRegistry) listWorkspaceEntries(token, relSubpath string) (WorkspaceListResponse, error) {
	if r.isLocked() {
		return WorkspaceListResponse{}, errBridgeLocked
	}
	g, ok := r.getWorkspace(token)
	if !ok {
		return WorkspaceListResponse{}, os.ErrNotExist
	}
	relClean, err := sanitizeWorkspaceRelPath(relSubpath)
	if err != nil {
		return WorkspaceListResponse{}, err
	}
	targetDir, err := resolveWithinRoot(g.rootPath, relClean)
	if err != nil {
		return WorkspaceListResponse{}, err
	}
	entries, err := os.ReadDir(targetDir)
	if err != nil {
		return WorkspaceListResponse{}, err
	}
	resp := WorkspaceListResponse{
		GrantToken:   g.GrantToken,
		DisplayLabel: g.DisplayLabel,
		AccessMode:   g.AccessMode,
		Entries:      make([]WorkspaceEntry, 0, len(entries)),
	}
	for _, e := range entries {
		name := e.Name()
		entryRel := name
		if relClean != "" {
			entryRel = relClean + "/" + name
		}
		if isSensitivePath(entryRel) {
			resp.RedactedSkippedCount++
			continue
		}
		var size int64
		if info, statErr := e.Info(); statErr == nil && !info.IsDir() {
			size = info.Size()
		}
		resp.Entries = append(resp.Entries, WorkspaceEntry{
			Name:      name,
			RelPath:   entryRel,
			IsDir:     e.IsDir(),
			SizeBytes: size,
		})
	}
	return resp, nil
}

const workspaceMetaSniffLimit = 32 * 1024

func (r *localRegistry) openWorkspaceFile(token, relPath string) (*os.File, os.FileInfo, error) {
	f, st, _, err := r.openWorkspaceFileWithRel(token, relPath)
	return f, st, err
}

func (r *localRegistry) openWorkspaceFileWithRel(token, relPath string) (*os.File, os.FileInfo, string, error) {
	if r.isLocked() {
		return nil, nil, "", errBridgeLocked
	}
	g, ok := r.getWorkspace(token)
	if !ok {
		return nil, nil, "", os.ErrNotExist
	}
	relClean, err := sanitizeWorkspaceRelPath(relPath)
	if err != nil {
		return nil, nil, "", err
	}
	if relClean == "" {
		return nil, nil, "", os.ErrInvalid
	}
	resolved, err := resolveWithinRoot(g.rootPath, relClean)
	if err != nil {
		return nil, nil, "", err
	}
	st, err := os.Stat(resolved)
	if err != nil {
		return nil, nil, "", err
	}
	if !st.Mode().IsRegular() {
		return nil, st, "", os.ErrInvalid
	}
	f, err := os.Open(resolved)
	if err != nil {
		return nil, nil, "", err
	}
	return f, st, relClean, nil
}

func sniffWebPDimensions(data []byte) (int, int, bool) {
	if len(data) < 20 || string(data[0:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunkType := string(data[12:16])
	chunkSize := binary.LittleEndian.Uint32(data[16:20])
	switch chunkType {
	case "VP8 ":
		if chunkSize < 10 || len(data) < 30 {
			return 0, 0, false
		}
		// Bit 0 == 0 indicates keyframe; bytes 23..25 are the VP8 start code 0x9d 0x01 0x2a.
		if data[20]&0x01 != 0 || data[23] != 0x9d || data[24] != 0x01 || data[25] != 0x2a {
			return 0, 0, false
		}
		w := int(binary.LittleEndian.Uint16(data[26:28]) & 0x3fff)
		h := int(binary.LittleEndian.Uint16(data[28:30]) & 0x3fff)
		if w <= 0 || h <= 0 {
			return 0, 0, false
		}
		return w, h, true
	case "VP8L":
		if chunkSize < 5 || len(data) < 25 {
			return 0, 0, false
		}
		if data[20] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(data[21:25])
		if bits>>29 != 0 {
			return 0, 0, false
		}
		w := int(bits&0x3fff) + 1
		h := int((bits>>14)&0x3fff) + 1
		if w <= 0 || h <= 0 {
			return 0, 0, false
		}
		return w, h, true
	case "VP8X":
		if chunkSize < 10 || len(data) < 30 {
			return 0, 0, false
		}
		w := (int(data[24]) | int(data[25])<<8 | int(data[26])<<16) + 1
		h := (int(data[27]) | int(data[28])<<8 | int(data[29])<<16) + 1
		if w <= 0 || h <= 0 {
			return 0, 0, false
		}
		return w, h, true
	default:
		return 0, 0, false
	}
}

func sniffImageDimensions(head []byte) (int, int, string) {
	if len(head) == 0 {
		return 0, 0, ""
	}
	if w, h, ok := sniffWebPDimensions(head); ok {
		return w, h, "image/webp"
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(head))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, ""
	}
	switch format {
	case "png":
		return cfg.Width, cfg.Height, "image/png"
	case "jpeg":
		return cfg.Width, cfg.Height, "image/jpeg"
	case "gif":
		return cfg.Width, cfg.Height, "image/gif"
	default:
		return cfg.Width, cfg.Height, ""
	}
}

func buildWorkspaceFileMeta(grantToken, relClean string, f *os.File, st os.FileInfo) WorkspaceFileMeta {
	name := path.Base(relClean)
	head, _ := io.ReadAll(io.LimitReader(f, workspaceMetaSniffLimit))
	width, height, sniffedImageMIME := sniffImageDimensions(head)

	mt := mime.TypeByExtension(strings.ToLower(path.Ext(name)))
	if mt == "" {
		if sniffedImageMIME != "" {
			mt = sniffedImageMIME
		} else if len(head) > 0 {
			mt = http.DetectContentType(head)
		} else {
			mt = "application/octet-stream"
		}
	}

	var modTime string
	if !st.ModTime().IsZero() {
		modTime = st.ModTime().UTC().Format(time.RFC3339)
	}

	return WorkspaceFileMeta{
		GrantToken: grantToken,
		RelPath:    relClean,
		Name:       name,
		MIME:       mt,
		SizeBytes:  st.Size(),
		Width:      width,
		Height:     height,
		ModifiedAt: modTime,
	}
}
func allowedLocalMIME(v string) bool {
	return strings.HasPrefix(v, "image/") || strings.HasPrefix(v, "audio/") || strings.HasPrefix(v, "video/") || v == "application/pdf" || v == "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || v == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || v == "application/vnd.openxmlformats-officedocument.presentationml.presentation" || v == "application/msword" || v == "application/vnd.ms-excel" || v == "application/vnd.ms-powerpoint"
}

type localBridge struct {
	registry      *localRegistry
	server        *http.Server
	origin, token string
}

func startLocalBridge(registry *localRegistry) (*localBridge, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	bri := &localBridge{registry: registry, origin: "http://" + ln.Addr().String(), token: hex.EncodeToString(b)}
	bri.server = &http.Server{Handler: bri, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = bri.server.Serve(ln) }()
	return bri, nil
}
func (b *localBridge) close() error { return b.server.Close() }
func (b *localBridge) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	token := req.Header.Get("X-PA-Token")
	if token == "" {
		token = strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	}
	if token == "" {
		token = req.URL.Query().Get("token")
	}
	if req.Host != strings.TrimPrefix(b.origin, "http://") || subtle.ConstantTimeCompare([]byte(token), []byte(b.token)) != 1 {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if b.registry.isLocked() {
		http.Error(w, "Locked", http.StatusLocked)
		return
	}
	parts := strings.Split(strings.Trim(req.URL.Path, "/"), "/")
	if len(parts) == 2 && parts[0] == "capture" {
		data, ok := b.registry.getCapture(parts[1])
		if !ok {
			http.NotFound(w, req)
			return
		}
		mt := http.DetectContentType(data)
		if !strings.HasPrefix(mt, "image/") {
			mt = "application/octet-stream"
		}
		w.Header().Set("Content-Type", mt)
		http.ServeContent(w, req, "capture", time.Time{}, bytes.NewReader(data))
		return
	}
	if len(parts) >= 2 && parts[0] == "workspace" {
		b.serveWorkspace(w, req, parts[1], strings.Join(parts[2:], "/"))
		return
	}
	if len(parts) != 2 || parts[0] != "file" {
		http.NotFound(w, req)
		return
	}
	a, ok := b.registry.get(parts[1])
	if !ok {
		http.NotFound(w, req)
		return
	}
	f, err := os.Open(a.path)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", a.MIME)
	http.ServeContent(w, req, a.Name, time.Time{}, f)
}

func (b *localBridge) serveWorkspace(w http.ResponseWriter, req *http.Request, token, relPath string) {
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	if relPath == "" {
		relPath = req.URL.Query().Get("path")
	}
	wantMeta := req.URL.Query().Get("meta") == "1"
	if relPath == "" && !wantMeta {
		b.writeWorkspaceList(w, req, token, "")
		return
	}
	f, st, relClean, err := b.registry.openWorkspaceFileWithRel(token, relPath)
	if err != nil {
		if st != nil && st.IsDir() && !wantMeta {
			b.writeWorkspaceList(w, req, token, relPath)
			return
		}
		if wantMeta && errors.Is(err, os.ErrInvalid) {
			http.Error(w, "Bad Request", http.StatusBadRequest)
			return
		}
		b.writeWorkspaceError(w, req, err)
		return
	}
	defer f.Close()
	if wantMeta {
		b.writeWorkspaceFileMeta(w, req, token, relClean, f, st)
		return
	}
	mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(st.Name())))
	if mt == "" {
		mt = "application/octet-stream"
	}
	w.Header().Set("Content-Type", mt)
	http.ServeContent(w, req, st.Name(), time.Time{}, f)
}

func (b *localBridge) writeWorkspaceFileMeta(w http.ResponseWriter, req *http.Request, token, relClean string, f *os.File, st os.FileInfo) {
	meta := buildWorkspaceFileMeta(token, relClean, f, st)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if req.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(meta)
	}
}

func (b *localBridge) writeWorkspaceList(w http.ResponseWriter, req *http.Request, token, relSubpath string) {
	list, err := b.registry.listWorkspaceEntries(token, relSubpath)
	if err != nil {
		b.writeWorkspaceError(w, req, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if req.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(list)
	}
}

func (b *localBridge) writeWorkspaceError(w http.ResponseWriter, req *http.Request, err error) {
	switch {
	case errors.Is(err, errBridgeLocked):
		http.Error(w, "Locked", http.StatusLocked)
	case errors.Is(err, errSensitivePathBlocked):
		http.Error(w, "sensitive_path_blocked", http.StatusForbidden)
	case errors.Is(err, os.ErrNotExist):
		http.NotFound(w, req)
	default:
		http.Error(w, "Forbidden", http.StatusForbidden)
	}
}

// NativeAssistant is the deliberately small, JSON-safe native bridge exposed to the renderer.
type NativeAssistant struct {
	allowed             func(context.Context) bool
	registry            *localRegistry
	bridge              *localBridge
	daemon              *Daemon
	server              *serverState
	capture             CaptureProvider
	portBridge          *PortBridge
	openURI             func(string) error
	mu                  sync.Mutex
	locked              bool
	hotkey, traySummary string
	spotlight           bool
	setLockState        func(bool) error
	capsuleKey          string
	capsuleAlways       bool
	capsuleVisible      bool
	capsuleBadge        CapsuleApprovalBadge
	capsuleHandoff      *CapsuleDispatchHandoff
	onDispatchHandoff   func(CapsuleDispatchHandoff)
	showCapsule         func(bool)
	openMain            func()
	pick                func(context.Context) ([]string, error)
	pickDir             func(context.Context) ([]string, error)
}

type CaptureProvider func() ([]byte, error)

func (n *NativeAssistant) PickLocalOfficeFiles(ctx context.Context, unexpected ...any) ([]LocalAsset, error) {
	if len(unexpected) != 0 {
		return nil, fmt.Errorf("file picker does not accept arguments")
	}
	if n.pick == nil {
		return nil, fmt.Errorf("file picker unavailable")
	}
	paths, err := n.pick(ctx)
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return []LocalAsset{}, nil
	}
	return n.pickLocalOfficeFiles(ctx, paths)
}
func (n *NativeAssistant) PickLocalOfficeFilesForPaths(paths []string) ([]LocalAsset, error) {
	return n.pickLocalOfficeFiles(context.Background(), paths)
}
func (n *NativeAssistant) pickLocalOfficeFiles(ctx context.Context, paths []string) ([]LocalAsset, error) {
	if n.allowed != nil && !n.allowed(ctx) {
		return nil, fmt.Errorf("untrusted caller")
	}
	if n.registry == nil {
		return nil, fmt.Errorf("bridge unavailable")
	}
	out := make([]LocalAsset, 0, len(paths))
	for _, p := range paths {
		a, err := n.registry.register(p)
		if err != nil {
			return nil, err
		}
		a.LoopbackURL = n.bridge.origin + "/file/" + strings.TrimPrefix(a.Ref, "pa-local://file/") + "?token=" + n.bridge.token
		out = append(out, a)
	}
	return out, nil
}
func (n *NativeAssistant) localJSON(a LocalAsset) []byte { v, _ := json.Marshal(a); return v }

// GrantReadOnlyWorkspace opens the native directory picker (when configured) and returns an opaque
// read-only workspace grant token. It never exposes raw host filesystem paths to WebView and fails
// closed with 423 Locked when the device/screen is locked.
func (n *NativeAssistant) GrantReadOnlyWorkspace(ctx context.Context, unexpected ...any) (WorkspaceGrant, error) {
	if len(unexpected) != 0 {
		return WorkspaceGrant{}, fmt.Errorf("workspace picker does not accept arguments")
	}
	if !n.allowedContext(ctx) {
		return WorkspaceGrant{}, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return WorkspaceGrant{}, errBridgeLocked
	}
	if n.pickDir == nil {
		return WorkspaceGrant{}, fmt.Errorf("workspace picker unavailable")
	}
	dirs, err := n.pickDir(ctx)
	if err != nil {
		return WorkspaceGrant{}, err
	}
	if len(dirs) == 0 {
		return WorkspaceGrant{}, fmt.Errorf("no workspace selected")
	}
	return n.grantWorkspacePath(ctx, dirs[0])
}

// GrantReadOnlyWorkspaceForPath registers a specific directory as a read-only opaque workspace grant.
func (n *NativeAssistant) GrantReadOnlyWorkspaceForPath(dirPath string) (WorkspaceGrant, error) {
	return n.grantWorkspacePath(context.Background(), dirPath)
}

func (n *NativeAssistant) grantWorkspacePath(ctx context.Context, dirPath string) (WorkspaceGrant, error) {
	if !n.allowedContext(ctx) {
		return WorkspaceGrant{}, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return WorkspaceGrant{}, errBridgeLocked
	}
	if n.registry == nil {
		return WorkspaceGrant{}, fmt.Errorf("bridge unavailable")
	}
	grant, err := n.registry.grantWorkspace(dirPath)
	if err != nil {
		return WorkspaceGrant{}, err
	}
	if n.bridge != nil {
		grant.LoopbackURL = n.bridge.origin + "/workspace/" + grant.GrantToken + "?token=" + n.bridge.token
	}
	return grant, nil
}

// ListWorkspaceGrants returns active read-only opaque workspace grants. Fails closed with 423 when locked.
func (n *NativeAssistant) ListWorkspaceGrants(ctx context.Context) ([]WorkspaceGrant, error) {
	if !n.allowedContext(ctx) {
		return nil, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return nil, errBridgeLocked
	}
	if n.registry == nil {
		return nil, fmt.Errorf("bridge unavailable")
	}
	grants, err := n.registry.listWorkspaces()
	if err != nil {
		return nil, err
	}
	if n.bridge != nil {
		for i := range grants {
			grants[i].LoopbackURL = n.bridge.origin + "/workspace/" + grants[i].GrantToken + "?token=" + n.bridge.token
		}
	}
	return grants, nil
}

// RevokeWorkspaceGrant revokes an active read-only workspace grant token.
func (n *NativeAssistant) RevokeWorkspaceGrant(ctx context.Context, grantToken string) (bool, error) {
	if !n.allowedContext(ctx) {
		return false, fmt.Errorf("untrusted caller")
	}
	if n.isHostLocked() {
		return false, errBridgeLocked
	}
	if n.registry == nil {
		return false, fmt.Errorf("bridge unavailable")
	}
	return n.registry.revokeWorkspace(strings.TrimSpace(grantToken)), nil
}

func (n *NativeAssistant) isHostLocked() bool {
	n.mu.Lock()
	locked := n.locked
	n.mu.Unlock()
	if locked {
		return true
	}
	return n.registry != nil && n.registry.isLocked()
}
