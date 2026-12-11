package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLocalBridgeRangePrivacyAndLock(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "notes.pdf")
	if err := os.WriteFile(file, []byte("0123456789abcdef"), 0600); err != nil {
		t.Fatal(err)
	}
	reg := newLocalRegistry()
	asset, err := reg.register(file)
	if err != nil {
		t.Fatal(err)
	}
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	for _, tc := range []struct {
		rangeHeader string
		status      int
		body        string
	}{{"bytes=0-3", http.StatusPartialContent, "0123"}, {"bytes=100-101", http.StatusRequestedRangeNotSatisfiable, ""}} {
		r := httptest.NewRequest(http.MethodGet, b.origin+"/file/"+strings.TrimPrefix(asset.Ref, "pa-local://file/"), nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		r.Header.Set("Range", tc.rangeHeader)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		if w.Code != tc.status || (tc.body != "" && w.Body.String() != tc.body) {
			t.Fatalf("range=%s code=%d body=%q", tc.rangeHeader, w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), dir) || strings.Contains(asset.Ref, dir) {
			t.Fatal("filesystem path leaked")
		}
	}
	reg.setLocked(true)
	r := httptest.NewRequest(http.MethodGet, b.origin+"/file/x", nil)
	r.Host = strings.TrimPrefix(b.origin, "http://")
	r.Header.Set("X-PA-Token", b.token)
	w := httptest.NewRecorder()
	b.ServeHTTP(w, r)
	if w.Code != http.StatusLocked {
		t.Fatal(w.Code)
	}
}

func TestWorkspaceOpaqueGrantAndReadOnlyListing(t *testing.T) {
	dir := t.TempDir()
	wsDir := filepath.Join(dir, "my-project")
	if err := os.MkdirAll(filepath.Join(wsDir, ".ssh"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, "README.md"), []byte("# Hello Lares\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, ".env"), []byte("SECRET=1"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, ".env.local"), []byte("TOKEN=2"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, "cert.pem"), []byte("PEM"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, "tls.key"), []byte("KEY"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, ".ssh", "id_rsa"), []byte("SSHKEY"), 0600); err != nil {
		t.Fatal(err)
	}

	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()

	n := &NativeAssistant{
		registry: reg,
		bridge:   b,
		pickDir:  func(context.Context) ([]string, error) { return []string{wsDir}, nil },
	}
	grant, err := n.GrantReadOnlyWorkspace(context.Background())
	if err != nil {
		t.Fatalf("GrantReadOnlyWorkspace failed: %v", err)
	}
	if !strings.HasPrefix(grant.GrantToken, "pa_ws_") || grant.AccessMode != "readonly" || grant.DisplayLabel != "my-project" {
		t.Fatalf("unexpected grant: %+v", grant)
	}
	rawJSON, _ := json.Marshal(grant)
	if strings.Contains(string(rawJSON), dir) || strings.Contains(string(rawJSON), wsDir) {
		t.Fatalf("raw host path leaked in grant JSON: %s", string(rawJSON))
	}

	doReq := func(method, reqPath string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, b.origin+reqPath, nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		return w
	}

	// List root: only README.md visible, 5 sensitive entries redacted (.ssh, .env, .env.local, cert.pem, tls.key).
	w := doReq(http.MethodGet, "/workspace/"+grant.GrantToken)
	if w.Code != http.StatusOK {
		t.Fatalf("list workspace status=%d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), ".env") || strings.Contains(w.Body.String(), ".ssh") {
		t.Fatalf("sensitive info or host path leaked in listing: %s", w.Body.String())
	}
	var list WorkspaceListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.RedactedSkippedCount != 5 || len(list.Entries) != 1 || list.Entries[0].Name != "README.md" {
		t.Fatalf("unexpected listing: %+v", list)
	}

	// Read allowed file.
	w = doReq(http.MethodGet, "/workspace/"+grant.GrantToken+"/README.md")
	if w.Code != http.StatusOK || w.Body.String() != "# Hello Lares\n" {
		t.Fatalf("read README status=%d body=%q", w.Code, w.Body.String())
	}

	// Write methods rejected (read-only).
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		w = doReq(method, "/workspace/"+grant.GrantToken+"/README.md")
		if w.Code != http.StatusMethodNotAllowed {
			t.Fatalf("method %s expected 405, got %d", method, w.Code)
		}
	}

	// Revoke grant.
	revoked, err := n.RevokeWorkspaceGrant(context.Background(), grant.GrantToken)
	if err != nil || !revoked {
		t.Fatalf("revoke failed: %v %v", revoked, err)
	}
	w = doReq(http.MethodGet, "/workspace/"+grant.GrantToken)
	if w.Code != http.StatusNotFound {
		t.Fatalf("revoked workspace expected 404, got %d", w.Code)
	}
}

func TestWorkspaceSensitivePathDenylist(t *testing.T) {
	dir := t.TempDir()
	sshDir := filepath.Join(dir, ".ssh")
	if err := os.MkdirAll(sshDir, 0700); err != nil {
		t.Fatal(err)
	}
	wsDir := filepath.Join(dir, "repo")
	if err := os.MkdirAll(filepath.Join(wsDir, ".ssh"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(wsDir, "certs"), 0700); err != nil {
		t.Fatal(err)
	}
	for rel, content := range map[string]string{
		".env":            "A=1",
		".env.production": "B=2",
		".ssh/id_rsa":     "PRIVATE",
		"certs/site.pem":  "CERT",
		"certs/priv.key":  "KEY",
	} {
		if err := os.WriteFile(filepath.Join(wsDir, rel), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}

	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()

	// Granting .ssh directly must be rejected.
	if _, err := reg.grantWorkspace(sshDir); err == nil || !strings.Contains(err.Error(), "sensitive_path_blocked") {
		t.Fatalf("expected sensitive_path_blocked for .ssh dir, got %v", err)
	}

	// Registering a sensitive file directly must be rejected.
	if _, err := reg.register(filepath.Join(wsDir, ".env")); err == nil || !strings.Contains(err.Error(), "sensitive_path_blocked") {
		t.Fatalf("expected sensitive_path_blocked for .env file, got %v", err)
	}

	grant, err := reg.grantWorkspace(wsDir)
	if err != nil {
		t.Fatal(err)
	}

	for _, blocked := range []string{
		".env",
		".env.production",
		".ssh",
		".ssh/id_rsa",
		"certs/site.pem",
		"certs/priv.key",
		"../.ssh",
	} {
		r := httptest.NewRequest(http.MethodGet, b.origin+"/workspace/"+grant.GrantToken+"/"+blocked, nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("path %q expected 403, got %d (%s)", blocked, w.Code, w.Body.String())
		}
	}
}

func TestWorkspaceGrantAndReadFailClosed423OnLock(t *testing.T) {
	wsDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(wsDir, "doc.txt"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	n := &NativeAssistant{
		registry: reg,
		bridge:   b,
		pickDir:  func(context.Context) ([]string, error) { return []string{wsDir}, nil },
	}
	grant, err := n.GrantReadOnlyWorkspaceForPath(wsDir)
	if err != nil {
		t.Fatal(err)
	}

	n.OnSystemLockChanged(true)

	if _, err := n.GrantReadOnlyWorkspace(context.Background()); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on GrantReadOnlyWorkspace while locked, got %v", err)
	}
	if _, err := n.GrantReadOnlyWorkspaceForPath(wsDir); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on GrantReadOnlyWorkspaceForPath while locked, got %v", err)
	}
	if _, err := n.ListWorkspaceGrants(context.Background()); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on ListWorkspaceGrants while locked, got %v", err)
	}
	if _, err := n.RevokeWorkspaceGrant(context.Background(), grant.GrantToken); err == nil || !strings.Contains(err.Error(), "423") {
		t.Fatalf("expected 423 on RevokeWorkspaceGrant while locked, got %v", err)
	}

	for _, p := range []string{"/workspace/" + grant.GrantToken, "/workspace/" + grant.GrantToken + "/doc.txt"} {
		r := httptest.NewRequest(http.MethodGet, b.origin+p, nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		if w.Code != http.StatusLocked {
			t.Fatalf("locked %s expected 423, got %d", p, w.Code)
		}
	}

	// Unlock restores read-only access.
	n.OnSystemLockChanged(false)
	r := httptest.NewRequest(http.MethodGet, b.origin+"/workspace/"+grant.GrantToken+"/doc.txt", nil)
	r.Host = strings.TrimPrefix(b.origin, "http://")
	r.Header.Set("X-PA-Token", b.token)
	w := httptest.NewRecorder()
	b.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Body.String() != "ok" {
		t.Fatalf("unlocked read expected 200 ok, got %d %q", w.Code, w.Body.String())
	}
}

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 255, G: 128, B: 64, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 32, G: 160, B: 220, A: 255})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestGIF(t *testing.T, w, h int) []byte {
	t.Helper()
	palette := color.Palette{color.Black, color.White}
	img := image.NewPaletted(image.Rect(0, 0, w, h), palette)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestWebPVP8(w, h int) []byte {
	buf := make([]byte, 30)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8 ")
	binary.LittleEndian.PutUint32(buf[16:20], 10)
	// Keyframe tag (bit 0 == 0) + VP8 start code 0x9d 0x01 0x2a.
	buf[23], buf[24], buf[25] = 0x9d, 0x01, 0x2a
	binary.LittleEndian.PutUint16(buf[26:28], uint16(w))
	binary.LittleEndian.PutUint16(buf[28:30], uint16(h))
	return buf
}

func makeTestWebPVP8L(w, h int) []byte {
	buf := make([]byte, 25)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8L")
	binary.LittleEndian.PutUint32(buf[16:20], 5)
	buf[20] = 0x2f
	bits := uint32((w-1)&0x3fff) | (uint32((h-1)&0x3fff) << 14)
	binary.LittleEndian.PutUint32(buf[21:25], bits)
	return buf
}

func makeTestWebPVP8X(w, h int) []byte {
	buf := make([]byte, 30)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(buf)-8))
	copy(buf[8:12], "WEBP")
	copy(buf[12:16], "VP8X")
	binary.LittleEndian.PutUint32(buf[16:20], 10)
	wMinus1 := w - 1
	hMinus1 := h - 1
	buf[24], buf[25], buf[26] = byte(wMinus1), byte(wMinus1>>8), byte(wMinus1>>16)
	buf[27], buf[28], buf[29] = byte(hMinus1), byte(hMinus1>>8), byte(hMinus1>>16)
	return buf
}

func TestWorkspaceFileMetaImagesAndNonImages(t *testing.T) {
	dir := t.TempDir()
	wsDir := filepath.Join(dir, "media-workspace")
	if err := os.MkdirAll(filepath.Join(wsDir, "images"), 0700); err != nil {
		t.Fatal(err)
	}

	pngBytes := makeTestPNG(t, 120, 80)
	jpgBytes := makeTestJPEG(t, 64, 48)
	gifBytes := makeTestGIF(t, 32, 24)
	vp8Bytes := makeTestWebPVP8(320, 240)
	vp8lBytes := makeTestWebPVP8L(640, 480)
	vp8xBytes := makeTestWebPVP8X(1920, 1080)
	textBytes := []byte("# Notes\nJust markdown text.\n")
	corruptPNG := []byte("not-actually-a-png-file")

	files := map[string][]byte{
		"images/sample.png": pngBytes,
		"images/photo.jpg":  jpgBytes,
		"images/anim.gif":   gifBytes,
		"images/lossy.webp": vp8Bytes,
		"images/lossless":   vp8lBytes, // no extension: MIME sniffed from header
		"images/ext.webp":   vp8xBytes,
		"README.md":         textBytes,
		"images/broken.png": corruptPNG,
	}
	for rel, data := range files {
		if err := os.WriteFile(filepath.Join(wsDir, filepath.FromSlash(rel)), data, 0600); err != nil {
			t.Fatal(err)
		}
	}

	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()

	grant, err := reg.grantWorkspace(wsDir)
	if err != nil {
		t.Fatal(err)
	}

	doReq := func(method, reqPath string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, b.origin+reqPath, nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		return w
	}

	imageCases := []struct {
		rel      string
		name     string
		wantMIME string
		wantW    int
		wantH    int
		wantSize int64
	}{
		{"images/sample.png", "sample.png", "image/png", 120, 80, int64(len(pngBytes))},
		{"images/photo.jpg", "photo.jpg", "image/jpeg", 64, 48, int64(len(jpgBytes))},
		{"images/anim.gif", "anim.gif", "image/gif", 32, 24, int64(len(gifBytes))},
		{"images/lossy.webp", "lossy.webp", "image/webp", 320, 240, int64(len(vp8Bytes))},
		{"images/lossless", "lossless", "image/webp", 640, 480, int64(len(vp8lBytes))},
		{"images/ext.webp", "ext.webp", "image/webp", 1920, 1080, int64(len(vp8xBytes))},
	}

	for _, tc := range imageCases {
		w := doReq(http.MethodGet, "/workspace/"+grant.GrantToken+"/"+tc.rel+"?meta=1")
		if w.Code != http.StatusOK {
			t.Fatalf("meta %s status=%d body=%s", tc.rel, w.Code, w.Body.String())
		}
		if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
			t.Fatalf("meta %s expected application/json, got %q", tc.rel, ct)
		}
		raw := w.Body.String()
		if strings.Contains(raw, dir) || strings.Contains(raw, wsDir) {
			t.Fatalf("host path leaked in meta response for %s: %s", tc.rel, raw)
		}
		var meta WorkspaceFileMeta
		if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil {
			t.Fatalf("unmarshal meta %s: %v", tc.rel, err)
		}
		if meta.GrantToken != grant.GrantToken || meta.RelPath != tc.rel || meta.Name != tc.name {
			t.Fatalf("unexpected identity for %s: %+v", tc.rel, meta)
		}
		if meta.MIME != tc.wantMIME {
			t.Fatalf("meta %s expected mime %q, got %q", tc.rel, tc.wantMIME, meta.MIME)
		}
		if meta.SizeBytes != tc.wantSize || meta.Width != tc.wantW || meta.Height != tc.wantH {
			t.Fatalf("meta %s expected size=%d %dx%d, got %+v", tc.rel, tc.wantSize, tc.wantW, tc.wantH, meta)
		}
		if _, err := time.Parse(time.RFC3339, meta.ModifiedAt); err != nil {
			t.Fatalf("meta %s invalid modified_at %q: %v", tc.rel, meta.ModifiedAt, err)
		}
	}

	// Non-image and corrupted image must omit width and height (never fabricate 0).
	for _, rel := range []string{"README.md", "images/broken.png"} {
		w := doReq(http.MethodGet, "/workspace/"+grant.GrantToken+"/"+rel+"?meta=1")
		if w.Code != http.StatusOK {
			t.Fatalf("meta %s status=%d body=%s", rel, w.Code, w.Body.String())
		}
		raw := w.Body.String()
		if strings.Contains(raw, `"width"`) || strings.Contains(raw, `"height"`) {
			t.Fatalf("non-image/corrupt %s must omit width/height, got: %s", rel, raw)
		}
		if strings.Contains(raw, dir) || strings.Contains(raw, wsDir) {
			t.Fatalf("host path leaked in meta response for %s: %s", rel, raw)
		}
	}

	// HEAD ?meta=1 returns 200 JSON headers with empty body.
	w := doReq(http.MethodHead, "/workspace/"+grant.GrantToken+"/images/sample.png?meta=1")
	if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") || w.Body.Len() != 0 {
		t.Fatalf("HEAD meta unexpected: code=%d ct=%q len=%d", w.Code, w.Header().Get("Content-Type"), w.Body.Len())
	}

	// Non-meta file read remains 100% unchanged (returns raw PNG bytes).
	w = doReq(http.MethodGet, "/workspace/"+grant.GrantToken+"/images/sample.png")
	if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), pngBytes) {
		t.Fatalf("raw file read changed: code=%d len=%d", w.Code, w.Body.Len())
	}

	// Non-meta directory listing remains 100% unchanged.
	w = doReq(http.MethodGet, "/workspace/"+grant.GrantToken)
	if w.Code != http.StatusOK || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("root listing changed: code=%d ct=%q", w.Code, w.Header().Get("Content-Type"))
	}
	var list WorkspaceListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || len(list.Entries) != 2 {
		t.Fatalf("unexpected root listing: err=%v list=%+v", err, list)
	}
}

func TestWorkspaceFileMetaSecurityGates(t *testing.T) {
	dir := t.TempDir()
	wsDir := filepath.Join(dir, "repo")
	if err := os.MkdirAll(filepath.Join(wsDir, ".ssh"), 0700); err != nil {
		t.Fatal(err)
	}

	pngBytes := makeTestPNG(t, 40, 30)
	if err := os.WriteFile(filepath.Join(wsDir, "ok.png"), pngBytes, 0600); err != nil {
		t.Fatal(err)
	}
	for rel, content := range map[string]string{
		".env":        "SECRET=1",
		".ssh/id_rsa": "SSH-PRIVATE-KEY",
		"secret.key":  "PRIVATE-KEY",
		"cert.pem":    "CERTIFICATE",
	} {
		if err := os.WriteFile(filepath.Join(wsDir, filepath.FromSlash(rel)), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}

	// Symlink escaping workspace root.
	outsideFile := filepath.Join(dir, "outside.png")
	if err := os.WriteFile(outsideFile, pngBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, filepath.Join(wsDir, "escape.png")); err != nil {
		t.Fatal(err)
	}
	// Symlink inside workspace pointing to a sensitive file inside workspace.
	if err := os.Symlink(filepath.Join(wsDir, ".env"), filepath.Join(wsDir, "disguised.png")); err != nil {
		t.Fatal(err)
	}

	reg := newLocalRegistry()
	b, err := startLocalBridge(reg)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()

	grant, err := reg.grantWorkspace(wsDir)
	if err != nil {
		t.Fatal(err)
	}

	doMeta := func(rel string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, b.origin+"/workspace/"+grant.GrantToken+"/"+rel+"?meta=1", nil)
		r.Host = strings.TrimPrefix(b.origin, "http://")
		r.Header.Set("X-PA-Token", b.token)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		return w
	}

	// 1. Sensitive paths must return 403 sensitive_path_blocked.
	for _, blocked := range []string{".env", ".ssh/id_rsa", "secret.key", "cert.pem", "disguised.png"} {
		w := doMeta(blocked)
		if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "sensitive_path_blocked") {
			t.Fatalf("meta %q expected 403 sensitive_path_blocked, got %d %q", blocked, w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), wsDir) {
			t.Fatalf("host path leaked in sensitive error for %q: %s", blocked, w.Body.String())
		}
	}

	// 2. Symlink escaping workspace root must return 403 Forbidden without leaking host path.
	w := doMeta("escape.png")
	if w.Code != http.StatusForbidden {
		t.Fatalf("symlink escape ?meta=1 expected 403 Forbidden, got %d %q", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), outsideFile) {
		t.Fatalf("host path leaked in symlink escape error: %s", w.Body.String())
	}

	// 3. Locked bridge must fail closed with 423 Locked on ?meta=1.
	reg.setLocked(true)
	w = doMeta("ok.png")
	if w.Code != http.StatusLocked {
		t.Fatalf("locked ?meta=1 expected 423 Locked, got %d %q", w.Code, w.Body.String())
	}

	// Unlock restores ?meta=1 access.
	reg.setLocked(false)
	w = doMeta("ok.png")
	if w.Code != http.StatusOK {
		t.Fatalf("unlocked ?meta=1 expected 200 OK, got %d %q", w.Code, w.Body.String())
	}
	var meta WorkspaceFileMeta
	if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil {
		t.Fatal(err)
	}
	if meta.Width != 40 || meta.Height != 30 || meta.MIME != "image/png" {
		t.Fatalf("unexpected unlocked meta: %+v", meta)
	}
}
