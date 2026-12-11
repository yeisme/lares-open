package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"io/fs"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"regexp"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

// Assets are staged by build.mjs. The tracked fallback keeps standalone tests and builds valid.
//
//go:embed all:renderer
var renderer embed.FS

var appVersion = "0.1.0"

type appHandler struct {
	files      fs.FS
	mu         sync.RWMutex
	apiOrigin  string
	target     *url.URL
	proxy      *httputil.ReverseProxy
	portBridge *PortBridge
}

// setAPIOrigin switches the proxy target at runtime.
func (h *appHandler) setAPIOrigin(origin string) {
	u, err := url.Parse(origin)
	if err != nil {
		return
	}
	h.mu.Lock()
	h.apiOrigin, h.target = origin, u
	h.mu.Unlock()
}

func (h *appHandler) currentTarget() *url.URL {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.target
}

func newAppHandler(files fs.FS, apiOrigin string) *appHandler {
	h := &appHandler{files: files}
	h.setAPIOrigin(apiOrigin)
	p := &httputil.ReverseProxy{
		Transport: http.DefaultTransport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(h.currentTarget())
			// Keep operation identity while removing browser and network provenance.
			for _, key := range []string{"Origin", "Referer", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
				pr.Out.Header.Del(key)
			}
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "local API unavailable", http.StatusBadGateway)
		},
	}
	h.proxy = p
	return h
}

const localOwnerHeader = "X-PA-Local-Owner"

func (h *appHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.URL.Scheme == "mygo" && r.URL.Host != "localhost" && r.URL.Host != "mygo.localhost" {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/v1" || strings.HasPrefix(r.URL.Path, "/v1/") || r.URL.Path == "/api/v1" || strings.HasPrefix(r.URL.Path, "/api/v1/") {
		if r.Method == http.MethodConnect {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if h.portBridge != nil {
			h.portBridge.CaptureRequestAuth(r)
		}
		h.proxy.ServeHTTP(w, r)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if strings.ContainsAny(r.URL.Path, "\\\x00") || strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2e") || strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%5c") {
		http.Error(w, "bad path", http.StatusBadRequest)
		return
	}
	for _, segment := range strings.Split(r.URL.Path, "/") {
		if segment == "." || segment == ".." {
			http.Error(w, "bad path", http.StatusBadRequest)
			return
		}
	}
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if name == "." || name == "" {
		name = "index.html"
	}
	data, err := fs.ReadFile(h.files, name)
	if err != nil && !strings.Contains(path.Base(name), ".") {
		data, err = fs.ReadFile(h.files, "index.html")
	}
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if strings.EqualFold(path.Ext(name), ".html") || !strings.Contains(path.Base(name), ".") {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy(string(data)))
	} else {
		w.Header().Set("Content-Type", mimeFor(name))
	}
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
func contentSecurityPolicy(html string) string {
	hashes := ""
	for _, match := range regexp.MustCompile(`(?is)<script\\b([^>]*)>(.*?)</script>`).FindAllStringSubmatch(html, -1) {
		if regexp.MustCompile(`(?i)\\bsrc\\s*=`).MatchString(match[1]) || match[2] == "" {
			continue
		}
		digest := sha256.Sum256([]byte(strings.ReplaceAll(strings.ReplaceAll(match[2], "\\r\\n", "\\n"), "\\r", "\\n")))
		hashes += " 'sha256-" + base64.StdEncoding.EncodeToString(digest[:]) + "'"
	}
	return "default-src 'self'; script-src 'self'" + hashes + "; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* wss://*; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; style-src 'self' 'unsafe-inline'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'"
}

func mimeFor(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".html":
		return "text/html; charset=utf-8"
	case ".json":
		return "application/json"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	default:
		return "application/octet-stream"
	}
}

func trustedCall(ctx context.Context, devOrigin string) bool {
	p, w := mygo.CallerPage(ctx), mygo.CallerWindow(ctx)
	return p != nil && w != nil && p == w.Page() && allowedOrigin(p.URL(), devOrigin)
}

func main() {
	c, err := resolveConfig(os.Getenv, mygo.IsDev())
	if err != nil {
		log.Fatal(err)
	}
	files, _ := fs.Sub(renderer, "renderer")
	// 应用名与下面的数据目录决定已有安装的数据位置，改名为 Lares 时保持不变
	mygo.App.SetName("Personal Assistant")
	data, err := mygo.App.Path(mygo.PathAppData)
	if err != nil {
		log.Fatal(err)
	}
	userData := data + string(os.PathSeparator) + "PersonalAssistant" + string(os.PathSeparator) + "MyGo"
	mygo.App.SetPath(mygo.PathUserData, userData)
	handler := newAppHandler(files, c.apiOrigin)
	d := NewDaemon(userData+string(os.PathSeparator)+"pgdata", nil)
	server := newServerState(userData, c, d.Origin, handler.setAPIOrigin)
	handler.setAPIOrigin(server.get().Origin)
	if err := mygo.Protocol.Handle("mygo", handler); err != nil {
		log.Fatal(err)
	}
	reg := newLocalRegistry()
	bridge, err := startLocalBridge(reg)
	if err != nil {
		log.Fatal(err)
	}
	defer bridge.close()
	portBridge := newPortBridge(func() string { return server.get().Origin })
	defer portBridge.UnbindAll()
	handler.portBridge = portBridge
	native := &NativeAssistant{
		allowed:  func(ctx context.Context) bool { return trustedCall(ctx, c.devOrigin) },
		registry: reg, bridge: bridge, daemon: d, server: server, capture: defaultCapture, portBridge: portBridge,
		pick: func(ctx context.Context) ([]string, error) {
			return mygo.Dialog.Open(mygo.OpenDialogOptions{
				Parent: mygo.CallerWindow(ctx), Title: "选择本机办公文件", Multiple: true,
				Filters: []mygo.FileFilter{{Name: "办公与媒体文件", Extensions: []string{"doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf", "png", "jpg", "jpeg", "webp", "mp3", "mp4", "wav", "m4a"}}},
			})
		},
	}
	native.capsuleKey, native.capsuleAlways = capsuleHotkey(os.Getenv), capsuleAlwaysShown(os.Getenv)
	mygo.Bind(native)
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	var window *mygo.Window
	startURL := c.startURL
	if err := mygo.App.RegisterURLScheme("lares"); err != nil {
		log.Print("Lares URL scheme registration unavailable")
	}
	mygo.App.OnOpenURL(func(raw string) {
		intent, err := ParseDeepLink(raw)
		if err != nil {
			return
		}
		target := strings.SplitN(c.startURL, "#", 2)[0] + intent.PreviewHash()
		if window == nil {
			startURL = target
			return
		}
		_ = window.Page().LoadURL(target)
		window.Show()
	})
	mygo.App.WhenReady(func() {
		window = mygo.NewWindow(mygo.WindowOptions{Title: "Lares", Width: 1440, Height: 900, Hidden: true, Page: mygo.PageOptions{DevTools: mygo.DevToolsDisabled}})
		window.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !allowedNavigation(e.URL, c.devOrigin) {
				e.PreventDefault()
			}
		})
		window.Page().SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
		window.Page().SetPermissionHandler(func(mygo.PermissionRequest) bool { return false })
		window.OnReadyToShow(func() { window.Show() })
		_ = window.Page().LoadURL(startURL)

		// Capsule: a 360x64 frameless always-on-top companion window, hotkey-toggled or always shown.
		capsule := mygo.NewWindow(capsuleWindowOptions())
		capsule.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !allowedNavigation(e.URL, c.devOrigin) {
				e.PreventDefault()
			}
		})
		capsule.Page().SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
		capsule.Page().SetPermissionHandler(func(mygo.PermissionRequest) bool { return false })
		native.mu.Lock()
		native.showCapsule = func(v bool) {
			if v {
				capsule.ShowInactive()
			} else {
				capsule.Hide()
			}
		}
		native.openMain = func() { window.Show() }
		native.mu.Unlock()
		if native.capsuleAlways {
			native.toggleCapsule()
		}
		if err := mygo.GlobalShortcut.Register(native.capsuleKey, func() { native.toggleCapsule() }); err != nil {
			log.Printf("capsule hotkey unavailable: %v", err)
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
