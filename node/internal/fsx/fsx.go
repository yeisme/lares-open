// Package fsx implements safe, read-only workspace file inspection for lares-node.
package fsx

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"lares/node/internal/proto"
	"lares/node/internal/security"
)

const (
	DefaultListLimit   = 500
	MaxListLimit       = 1000
	DefaultSearchLimit = 100
	MaxSearchLimit     = 300
	DefaultReadBytes   = 256 << 10
	MaxReadBytes       = 512 << 10
)

var skipSearchDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	"dist":         true,
	"build":        true,
	"target":       true,
	".venv":        true,
	"__pycache__":  true,
	"vendor":       true,
	".next":        true,
	".turbo":       true,
}

func expandHome(home, p string) string {
	if p == "" {
		return p
	}
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	if p == "~" {
		return home
	}
	if strings.HasPrefix(p, "~/") {
		return filepath.Join(home, strings.TrimPrefix(p, "~/"))
	}
	return p
}

// Roots returns safe browsable roots for a machine or thread cwd.
func Roots(ctx context.Context, home, threadCwd string) []proto.FsRoot {
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	var out []proto.FsRoot
	seen := map[string]bool{}
	add := func(raw, label, kind string) {
		if raw == "" {
			return
		}
		abs := expandHome(home, raw)
		if !filepath.IsAbs(abs) {
			return
		}
		eval, err := filepath.EvalSymlinks(abs)
		if err != nil {
			return
		}
		st, err := os.Stat(eval)
		if err != nil || !st.IsDir() || seen[eval] {
			return
		}
		seen[eval] = true
		out = append(out, proto.FsRoot{Root: eval, Label: label, Kind: kind, ReadOnly: true})
	}
	if threadCwd != "" {
		exp := expandHome(home, threadCwd)
		add(exp, filepath.Base(exp), "thread")
		if top := gitTopLevel(ctx, exp); top != "" {
			add(top, filepath.Base(top)+" (git)", "repo")
		}
	}
	if home != "" {
		add(home, "主目录 (~)", "home")
	}
	return out
}

func gitTopLevel(ctx context.Context, cwd string) string {
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "git", "rev-parse", "--show-toplevel")
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// ResolveSafe validates root and relPath, blocking traversal or symlink escapes outside root.
func ResolveSafe(home, root, relPath string) (evalRoot, evalTarget, cleanRel string, err error) {
	if root == "" {
		return "", "", "", proto.Errf(proto.CodeInvalidArgument, "root is required")
	}
	absRoot := expandHome(home, root)
	if !filepath.IsAbs(absRoot) {
		return "", "", "", proto.Errf(proto.CodeInvalidArgument, "root must be an absolute path")
	}
	evalRoot, err = filepath.EvalSymlinks(absRoot)
	if err != nil {
		return "", "", "", proto.Errf(proto.CodeNotFound, "root not found")
	}
	st, err := os.Stat(evalRoot)
	if err != nil || !st.IsDir() {
		return "", "", "", proto.Errf(proto.CodeNotFound, "root is not a directory")
	}
	if strings.ContainsRune(relPath, 0) {
		return "", "", "", proto.Errf(proto.CodeInvalidArgument, "invalid path")
	}
	relClean := filepath.Clean(strings.TrimLeft(filepath.FromSlash(relPath), string(filepath.Separator)))
	if relClean == "." || relPath == "" {
		return evalRoot, evalRoot, "", nil
	}
	if relClean == ".." || strings.HasPrefix(relClean, ".."+string(filepath.Separator)) || filepath.IsAbs(relClean) {
		return "", "", "", proto.Errf(proto.CodeInvalidArgument, "path escapes root")
	}
	joined := filepath.Join(evalRoot, relClean)
	evalTarget, err = filepath.EvalSymlinks(joined)
	if err != nil {
		if os.IsNotExist(err) {
			return "", "", "", proto.Errf(proto.CodeNotFound, "path not found")
		}
		return "", "", "", proto.Errf(proto.CodeInvalidArgument, "cannot resolve path")
	}
	relCheck, err := filepath.Rel(evalRoot, evalTarget)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return "", "", "", proto.Errf(proto.CodeForbidden, "symlink escapes root")
	}
	if relCheck == "." {
		relCheck = ""
	}
	return evalRoot, evalTarget, filepath.ToSlash(relCheck), nil
}

// IsSensitivePath returns true for private keys, credential stores, and .env secrets.
// The policy itself lives in internal/security so Owner-session rules share one definition.
func IsSensitivePath(relPath string) bool {
	return security.IsSensitivePath(relPath)
}

func gitStatusMap(ctx context.Context, root string) map[string]string {
	res := map[string]string{}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "git", "status", "--porcelain=v1", "-uall")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return res
	}
	for _, line := range strings.Split(string(out), "\n") {
		if len(line) < 4 {
			continue
		}
		code := strings.TrimSpace(line[:2])
		p := strings.TrimSpace(line[3:])
		if idx := strings.Index(p, " -> "); idx >= 0 {
			p = p[idx+4:]
		}
		p = strings.Trim(p, "\"")
		if p != "" {
			res[filepath.ToSlash(p)] = code
		}
	}
	return res
}

// List returns directory entries under root/relPath.
func List(ctx context.Context, home, root, relPath string, showHidden bool, limit int) (string, string, []proto.FsEntry, bool, error) {
	evalRoot, evalTarget, cleanRel, err := ResolveSafe(home, root, relPath)
	if err != nil {
		return "", "", nil, false, err
	}
	st, err := os.Stat(evalTarget)
	if err != nil || !st.IsDir() {
		return "", "", nil, false, proto.Errf(proto.CodeInvalidArgument, "target is not a directory")
	}
	if limit <= 0 {
		limit = DefaultListLimit
	}
	if limit > MaxListLimit {
		limit = MaxListLimit
	}
	dirents, err := os.ReadDir(evalTarget)
	if err != nil {
		return "", "", nil, false, proto.Errf(proto.CodeInternal, err.Error())
	}
	gitMap := gitStatusMap(ctx, evalRoot)
	var entries []proto.FsEntry
	for _, de := range dirents {
		name := de.Name()
		if !showHidden && strings.HasPrefix(name, ".") && name != ".github" {
			continue
		}
		if name == ".git" {
			continue
		}
		childRel := name
		if cleanRel != "" {
			childRel = cleanRel + "/" + name
		}
		info, ierr := de.Info()
		kind := "file"
		if de.IsDir() {
			kind = "dir"
		} else if de.Type()&os.ModeSymlink != 0 {
			if targetInfo, serr := os.Stat(filepath.Join(evalTarget, name)); serr == nil && targetInfo.IsDir() {
				kind = "dir"
			} else {
				kind = "symlink"
			}
		}
		var sz int64
		var mtime string
		if ierr == nil {
			if kind != "dir" {
				sz = info.Size()
			}
			mtime = info.ModTime().UTC().Format(time.RFC3339)
		}
		entries = append(entries, proto.FsEntry{
			Name:      name,
			RelPath:   childRel,
			Kind:      kind,
			SizeBytes: sz,
			Mtime:     mtime,
			GitStatus: gitMap[childRel],
			Sensitive: IsSensitivePath(childRel),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		di, dj := entries[i].Kind == "dir", entries[j].Kind == "dir"
		if di != dj {
			return di
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	truncated := false
	if len(entries) > limit {
		entries = entries[:limit]
		truncated = true
	}
	return evalRoot, cleanRel, entries, truncated, nil
}

// Search performs fast filename/path matching for Quick-Open inside root.
func Search(ctx context.Context, home, root, query string, limit int) (string, []proto.FsEntry, bool, error) {
	evalRoot, _, _, err := ResolveSafe(home, root, "")
	if err != nil {
		return "", nil, false, err
	}
	if limit <= 0 {
		limit = DefaultSearchLimit
	}
	if limit > MaxSearchLimit {
		limit = MaxSearchLimit
	}
	q := strings.ToLower(strings.TrimSpace(query))
	var candidates []string
	if gitFiles := listGitFiles(ctx, evalRoot); len(gitFiles) > 0 {
		candidates = gitFiles
	} else {
		candidates = walkFiles(evalRoot, 5000)
	}
	type scored struct {
		rel   string
		score int
	}
	var hits []scored
	for _, rel := range candidates {
		if IsSensitivePath(rel) {
			continue
		}
		low := strings.ToLower(rel)
		base := strings.ToLower(filepath.Base(rel))
		score := 99
		if q == "" {
			score = 10
		} else if base == q {
			score = 0
		} else if strings.HasPrefix(base, q) {
			score = 1
		} else if strings.Contains(base, q) {
			score = 2
		} else if strings.Contains(low, q) {
			score = 3
		} else {
			continue
		}
		hits = append(hits, scored{rel: rel, score: score})
	}
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score < hits[j].score
		}
		if len(hits[i].rel) != len(hits[j].rel) {
			return len(hits[i].rel) < len(hits[j].rel)
		}
		return hits[i].rel < hits[j].rel
	})
	truncated := false
	if len(hits) > limit {
		hits = hits[:limit]
		truncated = true
	}
	out := make([]proto.FsEntry, 0, len(hits))
	for _, h := range hits {
		info, _ := os.Stat(filepath.Join(evalRoot, filepath.FromSlash(h.rel)))
		var sz int64
		if info != nil {
			sz = info.Size()
		}
		out = append(out, proto.FsEntry{
			Name:      filepath.Base(h.rel),
			RelPath:   h.rel,
			Kind:      "file",
			SizeBytes: sz,
		})
	}
	return evalRoot, out, truncated, nil
}

func listGitFiles(ctx context.Context, root string) []string {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "git", "ls-files", "--cached", "--others", "--exclude-standard")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	var list []string
	for _, l := range strings.Split(string(out), "\n") {
		l = strings.TrimSpace(l)
		if l != "" {
			list = append(list, filepath.ToSlash(l))
		}
	}
	return list
}

func walkFiles(root string, capFiles int) []string {
	var list []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != root && skipSearchDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if rel, rerr := filepath.Rel(root, p); rerr == nil {
			list = append(list, filepath.ToSlash(rel))
			if len(list) >= capFiles {
				return fs.SkipAll
			}
		}
		return nil
	})
	return list
}

// Read returns a bounded slice of a non-sensitive file under root.
func Read(home, root, relPath string, offsetBytes int64, maxBytes int) (*proto.FsReadResult, error) {
	evalRoot, evalTarget, cleanRel, err := ResolveSafe(home, root, relPath)
	if err != nil {
		return nil, err
	}
	if IsSensitivePath(cleanRel) || IsSensitivePath(filepath.Base(evalTarget)) {
		return nil, proto.Errf(proto.CodeSensitiveBlocked, "reading sensitive file is blocked")
	}
	st, err := os.Stat(evalTarget)
	if err != nil {
		return nil, proto.Errf(proto.CodeNotFound, "file not found")
	}
	if st.IsDir() {
		return nil, proto.Errf(proto.CodeInvalidArgument, "target is a directory")
	}
	if offsetBytes < 0 {
		offsetBytes = 0
	}
	if maxBytes <= 0 {
		maxBytes = DefaultReadBytes
	}
	if maxBytes > MaxReadBytes {
		maxBytes = MaxReadBytes
	}
	f, err := os.Open(evalTarget)
	if err != nil {
		return nil, proto.Errf(proto.CodeInternal, err.Error())
	}
	defer f.Close()
	if offsetBytes > 0 {
		if _, err := f.Seek(offsetBytes, io.SeekStart); err != nil {
			return nil, proto.Errf(proto.CodeInvalidArgument, "invalid offset")
		}
	}
	buf := make([]byte, maxBytes)
	n, err := io.ReadFull(f, buf)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return nil, proto.Errf(proto.CodeInternal, err.Error())
	}
	buf = buf[:n]
	sum := sha256.Sum256(buf)
	ext := strings.ToLower(filepath.Ext(evalTarget))
	mt := mime.TypeByExtension(ext)
	if mt == "" {
		mt = http.DetectContentType(buf)
	}
	isBinary := bytes.IndexByte(buf, 0) >= 0 || !utf8.Valid(buf)
	truncated := offsetBytes+int64(n) < st.Size()
	res := &proto.FsReadResult{
		Root:      evalRoot,
		RelPath:   cleanRel,
		AbsPath:   evalTarget,
		Binary:    isBinary,
		Mime:      mt,
		SizeBytes: st.Size(),
		Truncated: truncated,
		SHA256:    hex.EncodeToString(sum[:]),
	}
	if !isBinary {
		res.Encoding = "utf8"
		res.Content = string(buf)
		res.LineCount = strings.Count(res.Content, "\n") + 1
		if res.Content == "" {
			res.LineCount = 0
		}
		return res, nil
	}
	if strings.HasPrefix(mt, "image/") && !truncated && st.Size() <= DefaultReadBytes {
		res.Encoding = "base64"
		res.Content = base64.StdEncoding.EncodeToString(buf)
		return res, nil
	}
	res.Encoding = "binary"
	res.Content = ""
	return res, nil
}
