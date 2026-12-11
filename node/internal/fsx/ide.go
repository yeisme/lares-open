package fsx

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"lares/node/internal/proto"
	"lares/node/internal/security"
)

// IDE search + quick-open + outline for the Mira workbench (contract:
// packages/contracts/src/ide-workbench.ts). Shapes mirror WorkspaceSearchHit,
// QuickOpenEntry and SymbolOutlineNode.

const (
	DefaultWorkspaceSearchMax = 150
	MaxWorkspaceSearchMax     = 500
	maxSearchFileBytes        = 2 << 20
	maxPreviewRunes           = 240
)

// SearchHit is one matching line (contract: WorkspaceSearchHit).
type SearchHit struct {
	Path    string `json:"path"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
	Preview string `json:"preview"`
}

// WorkspaceSearchResult wraps hits with the resolved root.
type WorkspaceSearchResult struct {
	Root      string      `json:"root"`
	Query     string      `json:"query"`
	Regex     bool        `json:"regex"`
	Hits      []SearchHit `json:"hits"`
	Truncated bool        `json:"truncated"`
	Engine    string      `json:"engine"` // "ripgrep" | "go"
}

// QuickOpenEntry is one fuzzy-matched file (contract: QuickOpenEntry).
type QuickOpenEntry struct {
	Path              string `json:"path"`
	Name              string `json:"name"`
	MachineRef        string `json:"machine_ref"`
	SizeBytes         int64  `json:"size_bytes"`
	IsSensitiveConfig bool   `json:"is_sensitive_config"`
}

// OutlineNode is one symbol in a file outline (contract: SymbolOutlineNode).
type OutlineNode struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"` // class | interface | type | function | method | const | struct | heading
	Line  int    `json:"line"`
	Depth int    `json:"depth"`
}

var rgAvailable = func() bool {
	_, err := exec.LookPath("rg")
	return err == nil
}()

func clampMax(n int) int {
	if n <= 0 {
		return DefaultWorkspaceSearchMax
	}
	if n > MaxWorkspaceSearchMax {
		return MaxWorkspaceSearchMax
	}
	return n
}

// matchGlob reports whether rel (slash-separated) matches any of the globs. A glob
// without a slash is matched against the basename; `**/` prefixes are implicit.
func matchGlob(rel, glob string) bool {
	g := strings.TrimSpace(filepath.ToSlash(glob))
	if g == "" {
		return false
	}
	g = strings.TrimPrefix(g, "./")
	base := filepath.Base(rel)
	if !strings.Contains(g, "/") {
		ok, _ := filepath.Match(g, base)
		return ok
	}
	if strings.HasPrefix(g, "**/") {
		ok, _ := filepath.Match(g[3:], rel)
		if ok {
			return true
		}
		ok, _ = filepath.Match(g[3:], base)
		return ok
	}
	ok, _ := filepath.Match(g, rel)
	return ok
}

// WorkspaceSearch finds query under root. It uses `rg --json` when available and
// falls back to a pure-Go scanner. Secrets are skipped; hard-denied paths are never
// read. includeGlobs narrows the file set (empty = all non-ignored files).
func WorkspaceSearch(ctx context.Context, home, root, query string, isRegex bool, includeGlobs []string, maxResults int) (*WorkspaceSearchResult, error) {
	evalRoot, _, _, err := ResolveSafe(home, root, "")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(query) == "" {
		return nil, proto.Errf(proto.CodeInvalidArgument, "query is required")
	}
	if strings.ContainsRune(query, 0) {
		return nil, proto.Errf(proto.CodeInvalidArgument, "query contains a null byte")
	}
	maxResults = clampMax(maxResults)
	res := &WorkspaceSearchResult{Root: evalRoot, Query: query, Regex: isRegex, Hits: []SearchHit{}}
	if len(query) > 500 {
		query = query[:500]
	}
	var re *regexp.Regexp
	if isRegex {
		re, err = regexp.Compile(query)
		if err != nil {
			return nil, proto.Errf(proto.CodeInvalidArgument, "invalid regex: "+err.Error())
		}
	}
	if rgAvailable {
		hits, err := searchWithRipgrep(ctx, evalRoot, query, isRegex, includeGlobs, maxResults)
		if err == nil {
			res.Hits, res.Truncated, res.Engine = hits, len(hits) >= maxResults, "ripgrep"
			return res, nil
		}
		// rg exits 1 for "no match" and 2 for error; both fall through to the Go engine,
		// which also gives us a consistent answer when rg is too old for --json.
	}
	hits, truncated := searchWithGo(evalRoot, re, strings.ToLower(query), includeGlobs, maxResults)
	res.Hits, res.Truncated, res.Engine = hits, truncated, "go"
	return res, nil
}

func searchWithRipgrep(ctx context.Context, root, query string, isRegex bool, globs []string, max int) ([]SearchHit, error) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	args := []string{"--json", "--no-messages", "--no-config", "--smart-case", "--max-filesize", "2M",
		"--max-count", strconv.Itoa(min(max, 200))}
	if !isRegex {
		args = append(args, "--fixed-strings")
	}
	for _, g := range globs {
		if strings.TrimSpace(g) != "" {
			args = append(args, "--glob", g)
		}
	}
	// rg's own ignore handling depends on repo state; make the skips explicit so
	// dependency dirs, VCS internals and binary assets are never searched.
	for _, g := range []string{"!.git/**", "!node_modules/**", "!dist/**", "!build/**", "!.venv/**"} {
		args = append(args, "--glob", g)
	}
	args = append(args, "--regexp", query, "--", ".")
	cmd := exec.CommandContext(cctx, "rg", args...)
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok && ee.ExitCode() == 1 {
			return []SearchHit{}, nil // no matches
		}
		return nil, err
	}
	hits := []SearchHit{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64<<10), 8<<20)
	for sc.Scan() && len(hits) < max {
		var ev struct {
			Type string `json:"type"`
			Data struct {
				Path    struct{ Text string } `json:"path"`
				Lines   struct{ Text string } `json:"lines"`
				LineNum int                   `json:"line_number"`
				AbsOff  int                   `json:"absolute_offset"`
			} `json:"data"`
		}
		if json.Unmarshal(sc.Bytes(), &ev) != nil || ev.Type != "match" {
			continue
		}
		p := strings.TrimPrefix(filepath.ToSlash(ev.Data.Path.Text), "./")
		if IsSensitivePath(p) || isBinaryName(p) || inSkippedDir(p) || security.HardDenied(filepath.Join(root, p)) {
			continue
		}
		hits = append(hits, SearchHit{Path: filepath.ToSlash(p), Line: ev.Data.LineNum, Column: columnOf(ev.Data.Lines.Text, query), Preview: previewOf(ev.Data.Lines.Text)})
	}
	return hits, nil
}

func inSkippedDir(rel string) bool {
	for _, seg := range strings.Split(filepath.ToSlash(rel), "/") {
		if skipSearchDirs[seg] {
			return true
		}
	}
	return false
}

func searchWithGo(root string, re *regexp.Regexp, lowerQuery string, globs []string, max int) ([]SearchHit, bool) {
	var hits []SearchHit
	truncated := false
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if hits != nil && len(hits) >= max {
			truncated = true
			return filepath.SkipAll
		}
		if d.IsDir() {
			if p != root && (skipSearchDirs[d.Name()] || d.Name() == ".git") {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, rerr := filepath.Rel(root, p)
		if rerr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if IsSensitivePath(rel) || !fileMatchesGlobs(rel, globs) || isBinaryName(rel) {
			return nil
		}
		fh, ferr := os.Open(p)
		if ferr != nil {
			return nil
		}
		defer fh.Close()
		if st, serr := fh.Stat(); serr == nil && st.Size() > maxSearchFileBytes {
			return nil
		}
		sc := bufio.NewScanner(fh)
		sc.Buffer(make([]byte, 64<<10), 4<<20)
		line := 0
		for sc.Scan() {
			line++
			text := sc.Text()
			if !utf8.ValidString(text) {
				continue
			}
			var col int
			if re != nil {
				loc := re.FindStringIndex(text)
				if loc == nil {
					continue
				}
				col = utf8.RuneCountInString(text[:loc[0]]) + 1
			} else {
				idx := strings.Index(strings.ToLower(text), lowerQuery)
				if idx < 0 {
					continue
				}
				col = utf8.RuneCountInString(text[:idx]) + 1
			}
			if len(hits) >= max {
				truncated = true
				return filepath.SkipAll
			}
			hits = append(hits, SearchHit{Path: rel, Line: line, Column: col, Preview: previewOf(text)})
		}
		return nil
	})
	return hits, truncated
}

func fileMatchesGlobs(rel string, globs []string) bool {
	if len(globs) == 0 {
		return true
	}
	for _, g := range globs {
		if matchGlob(rel, g) {
			return true
		}
	}
	return false
}

func isBinaryName(rel string) bool {
	switch strings.ToLower(filepath.Ext(rel)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".pdf", ".zip", ".gz", ".tar", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".mov", ".sqlite", ".db":
		return true
	}
	return false
}

func columnOf(line, query string) int {
	if i := strings.Index(strings.ToLower(line), strings.ToLower(query)); i >= 0 {
		return utf8.RuneCountInString(line[:i]) + 1
	}
	return 1
}

// previewOf trims a matched line to a bounded, single-line preview.
func previewOf(line string) string {
	line = strings.TrimSpace(line)
	line = strings.Map(func(r rune) rune {
		if r == '\t' {
			return ' '
		}
		if r < 0x20 && r != ' ' {
			return -1
		}
		return r
	}, line)
	if utf8.RuneCountInString(line) > maxPreviewRunes {
		line = string([]rune(line)[:maxPreviewRunes]) + "…"
	}
	return line
}

// QuickOpen returns files under root whose path fuzzy-matches query, ranked by
// (exact basename, prefix, substring, path). Secrets are surfaced as entries
// flagged is_sensitive_config (so the UI can show a lock) but are never read here.
func QuickOpen(ctx context.Context, home, root, query string, limit int) ([]QuickOpenEntry, error) {
	if limit <= 0 {
		limit = DefaultSearchLimit
	}
	if limit > MaxSearchLimit {
		limit = MaxSearchLimit
	}
	evalRoot, _, _, err := ResolveSafe(home, root, "")
	if err != nil {
		return nil, err
	}
	q := strings.ToLower(strings.TrimSpace(query))
	var candidates []string
	if gitFiles := listGitFiles(ctx, evalRoot); len(gitFiles) > 0 {
		candidates = gitFiles
	} else {
		candidates = walkFiles(evalRoot, 20000)
	}
	type scored struct {
		rel   string
		score int
	}
	var hits []scored
	for _, rel := range candidates {
		low := strings.ToLower(rel)
		base := strings.ToLower(filepath.Base(rel))
		score := 10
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
		} else if fuzzySubsequence(q, base) {
			score = 4
		} else {
			continue
		}
		hits = append(hits, scored{rel, score})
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
	out := make([]QuickOpenEntry, 0, min(len(hits), limit))
	for _, h := range hits {
		if len(out) >= limit {
			break
		}
		var sz int64
		if info, serr := os.Stat(filepath.Join(evalRoot, filepath.FromSlash(h.rel))); serr == nil {
			sz = info.Size()
		}
		out = append(out, QuickOpenEntry{Path: h.rel, Name: filepath.Base(h.rel), MachineRef: "local", SizeBytes: sz, IsSensitiveConfig: IsSensitivePath(h.rel)})
	}
	return out, nil
}

// fuzzySubsequence reports whether q's runes appear in s in order (simple fuzzy match).
func fuzzySubsequence(q, s string) bool {
	if q == "" {
		return true
	}
	i := 0
	for _, r := range s {
		if i < len(q) && r == rune(q[i]) {
			i++
		}
	}
	return i == len(q)
}

// outlineRule describes one line-based symbol pattern for a language family.
type outlineRule struct {
	kind    string
	pattern *regexp.Regexp
}

var outlineRules = map[string][]outlineRule{
	".go": {
		{"type", regexp.MustCompile(`^type\s+([A-Za-z_]\w*)\s`)},
		{"struct", regexp.MustCompile(`^type\s+([A-Za-z_]\w*)\s+struct\b`)},
		{"interface", regexp.MustCompile(`^type\s+([A-Za-z_]\w*)\s+interface\b`)},
		{"function", regexp.MustCompile(`^func\s+([A-Za-z_]\w*)\s*\(`)},
		{"method", regexp.MustCompile(`^func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*\(`)},
		{"const", regexp.MustCompile(`^const\s+([A-Za-z_]\w*)\b`)},
	},
	".ts": tsRules, ".tsx": tsRules, ".mts": tsRules, ".cts": tsRules, ".js": tsRules, ".jsx": tsRules, ".mjs": tsRules,
	".py": {
		{"class", regexp.MustCompile(`^class\s+([A-Za-z_]\w*)`)},
		{"function", regexp.MustCompile(`^(?:async\s+)?def\s+([A-Za-z_]\w*)`)},
		{"const", regexp.MustCompile(`^([A-Z_][A-Z0-9_]*)\s*=`)},
	},
	".rs": {
		{"struct", regexp.MustCompile(`^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)`)},
		{"interface", regexp.MustCompile(`^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)`)},
		{"type", regexp.MustCompile(`^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)`)},
		{"function", regexp.MustCompile(`^(?:pub(?:\([^)]*\))?\s+)?fn\s+([A-Za-z_]\w*)`)},
		{"const", regexp.MustCompile(`^(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_]\w*)`)},
	},
	".md": {{"heading", regexp.MustCompile(`^(#{1,6})\s+(.+?)\s*$`)}},
}

var tsRules = []outlineRule{
	{"class", regexp.MustCompile(`^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)`)},
	{"interface", regexp.MustCompile(`^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)`)},
	{"type", regexp.MustCompile(`^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)`)},
	{"function", regexp.MustCompile(`^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)`)},
	{"const", regexp.MustCompile(`^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)`)},
}

// Outline returns the symbol outline of one text file (code or markdown headings).
// Secrets and binary files are refused.
func Outline(home, root, relPath string) ([]OutlineNode, error) {
	evalRoot, evalTarget, cleanRel, err := ResolveSafe(home, root, relPath)
	if err != nil {
		return nil, err
	}
	if IsSensitivePath(cleanRel) {
		return nil, proto.Errf(proto.CodeSensitiveBlocked, "outline of sensitive file is blocked")
	}
	if security.HardDenied(evalTarget) || security.HardDenied(evalRoot) {
		return nil, proto.Errf(proto.CodeForbidden, "path is not accessible")
	}
	st, err := os.Stat(evalTarget)
	if err != nil {
		return nil, proto.Errf(proto.CodeNotFound, "file not found")
	}
	if st.IsDir() {
		return nil, proto.Errf(proto.CodeInvalidArgument, "target is a directory")
	}
	if st.Size() > maxSearchFileBytes {
		return nil, proto.Errf(proto.CodeInvalidArgument, "file is too large for an outline")
	}
	b, err := os.ReadFile(evalTarget)
	if err != nil {
		return nil, proto.Errf(proto.CodeInternal, err.Error())
	}
	if bytes.IndexByte(b, 0) >= 0 {
		return nil, proto.Errf(proto.CodeInvalidArgument, "binary files have no outline")
	}
	rules, ok := outlineRules[strings.ToLower(filepath.Ext(cleanRel))]
	if !ok {
		return []OutlineNode{}, nil
	}
	var out []OutlineNode
	for i, line := range strings.Split(string(b), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#!") {
			continue
		}
		for _, r := range rules {
			m := r.pattern.FindStringSubmatch(trimmed)
			if m == nil {
				continue
			}
			name := m[1]
			depth := 0
			if r.kind == "heading" {
				depth = len(m[1]) - 1
				name = m[2]
			}
			if r.kind == "type" {
				// Go `type X struct` also matches the generic type rule; keep the specific kind.
				if strings.Contains(trimmed, " struct") || strings.Contains(trimmed, " interface") {
					continue
				}
			}
			out = append(out, OutlineNode{Name: name, Kind: r.kind, Line: i + 1, Depth: depth})
			break
		}
	}
	if out == nil {
		out = []OutlineNode{}
	}
	return out, nil
}

// ReadOwnerConfig reads an Owner-editable secret (project .env* or ~/.ssh/config) for
// an authenticated Owner session. Hard-denied paths and every other secret are refused.
func ReadOwnerConfig(absPath string) (string, error) {
	switch security.OwnerSessionAccess(absPath) {
	case security.DenyHard:
		return "", proto.Errf(proto.CodeForbidden, "path is not accessible")
	case security.DenySensitive:
		return "", proto.Errf(proto.CodeSensitiveBlocked, "file is not an owner-editable config")
	}
	if security.HardDenied(absPath) {
		return "", proto.Errf(proto.CodeForbidden, "path is not accessible")
	}
	st, err := os.Stat(absPath)
	if err != nil {
		return "", proto.Errf(proto.CodeNotFound, "file not found")
	}
	if st.IsDir() {
		return "", proto.Errf(proto.CodeInvalidArgument, "target is a directory")
	}
	if st.Size() > DefaultReadBytes {
		return "", proto.Errf(proto.CodeInvalidArgument, "config file is too large")
	}
	b, err := os.ReadFile(absPath)
	if err != nil {
		return "", proto.Errf(proto.CodeInternal, err.Error())
	}
	return string(b), nil
}

// WriteOwnerConfig writes an Owner-editable secret atomically. It refuses to create
// a new file inside ~/.ssh (only an existing config may be rewritten) and never
// follows a symlink out of the allowed location.
func WriteOwnerConfig(absPath, content string, expectedMtimeMS int64) error {
	switch security.OwnerSessionAccess(absPath) {
	case security.DenyHard:
		return proto.Errf(proto.CodeForbidden, "path is not accessible")
	case security.DenySensitive:
		return proto.Errf(proto.CodeSensitiveBlocked, "file is not an owner-editable config")
	}
	if strings.ContainsRune(content, 0) {
		return proto.Errf(proto.CodeUnsafeText, "content contains a null byte")
	}
	st, err := os.Lstat(absPath)
	if err != nil {
		if os.IsNotExist(err) && isOwnerEnvPath(absPath) {
			return atomicWrite(absPath, []byte(content), 0o600)
		}
		return proto.Errf(proto.CodeNotFound, "file not found")
	}
	if st.Mode()&os.ModeSymlink != 0 {
		return proto.Errf(proto.CodeForbidden, "refusing to write through a symlink")
	}
	if expectedMtimeMS > 0 && st.ModTime().UnixMilli() != expectedMtimeMS {
		return proto.Errf(proto.CodeBusy, "file changed on disk; reload before saving")
	}
	return atomicWrite(absPath, []byte(content), 0o600)
}

func isOwnerEnvPath(absPath string) bool {
	base := strings.ToLower(filepath.Base(absPath))
	return base == ".env" || (strings.HasPrefix(base, ".env.") && base != ".env.example" && base != ".env.sample" && base != ".env.template")
}

func atomicWrite(path string, b []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".lares-*")
	if err != nil {
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	if err := tmp.Close(); err != nil {
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	if err := os.Chmod(tmpName, perm); err != nil {
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	if err := os.Rename(tmpName, path); err != nil {
		return proto.Errf(proto.CodeInternal, err.Error())
	}
	return nil
}
