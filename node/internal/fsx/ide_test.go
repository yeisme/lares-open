package fsx

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lares/node/internal/proto"
)

func ideFixture(t *testing.T) (root string) {
	t.Helper()
	root = t.TempDir()
	mkdir := func(rel string) string {
		p := filepath.Join(root, rel)
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	write := func(rel, body string) {
		mkdir(filepath.Dir(rel))
		if err := os.WriteFile(filepath.Join(root, rel), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("src/app.ts", "export function greet(name: string) {\n  return `hello ${name}`;\n}\nexport class App {}\ninterface Shape {}\nconst MAX = 10;\n")
	write("src/util.ts", "export function helper() {\n  // greet is used elsewhere\n  return greet('x');\n}\n")
	write("docs/README.md", "# Title\n\nintro\n\n## Section A\ntext\n### Sub\n## Section B\n")
	write("node_modules/dep/index.js", "greet in dependency must be skipped\n")
	write(".git/HEAD", "greet must never be searched\n")
	write(".env", "SECRET=greet\n")
	write("src/.env.local", "TOKEN=greet\n")
	write("assets/logo.png", "\x89PNG greet")
	return root
}

func forceGoEngine(t *testing.T) {
	t.Helper()
	prev := rgAvailable
	rgAvailable = false
	t.Cleanup(func() { rgAvailable = prev })
}

func TestWorkspaceSearchLiteralAndSecretsSkipped(t *testing.T) {
	root := ideFixture(t)
	res, err := WorkspaceSearch(context.Background(), "", root, "greet", false, nil, 50)
	if err != nil {
		t.Fatal(err)
	}
	if res.Engine != "ripgrep" && res.Engine != "go" {
		t.Fatalf("engine = %q", res.Engine)
	}
	paths := map[string]int{}
	for _, h := range res.Hits {
		paths[h.Path]++
		if h.Line < 1 || h.Column < 1 || h.Preview == "" {
			t.Fatalf("bad hit %+v", h)
		}
	}
	if paths["src/app.ts"] != 1 || paths["src/util.ts"] != 2 { // definition; comment + usage lines
		t.Fatalf("hits = %+v", res.Hits)
	}
	for _, h := range res.Hits {
		if strings.HasPrefix(h.Path, "./") {
			t.Fatalf("path must be repo-relative without ./: %+v", h)
		}
		if strings.HasPrefix(h.Path, "node_modules/") || strings.HasPrefix(h.Path, ".git/") || strings.Contains(h.Path, ".env") || strings.HasSuffix(h.Path, ".png") {
			t.Fatalf("forbidden file searched: %+v", h)
		}
	}
}

func TestWorkspaceSearchGoFallbackMatchesRipgrep(t *testing.T) {
	root := ideFixture(t)
	rg, err := WorkspaceSearch(context.Background(), "", root, "greet", false, nil, 50)
	if err != nil {
		t.Fatal(err)
	}
	forceGoEngine(t)
	goRes, err := WorkspaceSearch(context.Background(), "", root, "greet", false, nil, 50)
	if err != nil {
		t.Fatal(err)
	}
	if goRes.Engine != "go" {
		t.Fatalf("engine = %q", goRes.Engine)
	}
	if len(goRes.Hits) == 0 {
		t.Fatal("go engine found nothing")
	}
	// Both engines agree on the set of (path,line) matches.
	set := func(hs []SearchHit) map[string]bool {
		m := map[string]bool{}
		for _, h := range hs {
			m[fmt.Sprintf("%s#%d", h.Path, h.Line)] = true
		}
		return m
	}
	a, b := set(rg.Hits), set(goRes.Hits)
	if len(a) == 0 || len(a) != len(b) {
		t.Fatalf("engines disagree: ripgrep=%v go=%v", a, b)
	}
	for k := range a {
		if !b[k] {
			t.Fatalf("engines disagree on %s: ripgrep=%v go=%v", k, a, b)
		}
	}
}

func TestWorkspaceSearchRegexGlobsAndErrors(t *testing.T) {
	root := ideFixture(t)
	res, err := WorkspaceSearch(context.Background(), "", root, "exp(o)rt class", true, nil, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 1 || res.Hits[0].Path != "src/app.ts" {
		t.Fatalf("regex hits = %+v", res.Hits)
	}
	if res.Hits[0].Column != 1 {
		t.Fatalf("column = %d", res.Hits[0].Column)
	}
	// Glob narrows to docs only (Section A + Section B; "### Sub" has no "Section").
	res, err = WorkspaceSearch(context.Background(), "", root, "Section", false, []string{"**/*.md"}, 10)
	if err != nil || len(res.Hits) != 2 {
		t.Fatalf("globs = %+v %v", res.Hits, err)
	}
	for _, h := range res.Hits {
		if h.Path != "docs/README.md" {
			t.Fatalf("glob leaked: %+v", h)
		}
	}
	res, _ = WorkspaceSearch(context.Background(), "", root, "greet", false, []string{"*.ts"}, 10)
	for _, h := range res.Hits {
		if !strings.HasSuffix(h.Path, ".ts") {
			t.Fatalf("basename glob leaked: %+v", h)
		}
	}
	// max_results truncates and is reported.
	res, _ = WorkspaceSearch(context.Background(), "", root, "e", false, nil, 1)
	if len(res.Hits) != 1 {
		t.Fatalf("max_results ignored: %+v", res.Hits)
	}
	for _, q := range []string{"", "   ", "x\x00y"} {
		if _, err := WorkspaceSearch(context.Background(), "", root, q, false, nil, 10); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
			t.Fatalf("query %q: %v", q, err)
		}
	}
	if _, err := WorkspaceSearch(context.Background(), "", root, "([unclosed", true, nil, 10); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("bad regex: %v", err)
	}
	if _, err := WorkspaceSearch(context.Background(), "", "/definitely/not/here", "x", false, nil, 10); err == nil || err.(*proto.Error).Code != proto.CodeNotFound {
		t.Fatalf("missing root: %v", err)
	}
}

func TestQuickOpenRanksAndFlagsSensitive(t *testing.T) {
	root := ideFixture(t)
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Make it a git repo so ls-files is the candidate source (matches production).
	entries, err := QuickOpen(context.Background(), "", root, "app", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) == 0 || entries[0].Path != "src/app.ts" || entries[0].Name != "app.ts" || entries[0].MachineRef != "local" {
		t.Fatalf("entries = %+v", entries)
	}
	entries, _ = QuickOpen(context.Background(), "", root, ".env", 10)
	if len(entries) == 0 {
		t.Fatal("owner may list .env files in quick open (flagged, never read here)")
	}
	for _, e := range entries {
		if strings.Contains(e.Path, ".env") && !e.IsSensitiveConfig {
			t.Fatalf("sensitive flag missing: %+v", e)
		}
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Path, "node_modules/") || strings.HasPrefix(e.Path, ".git/") {
			t.Fatalf("forbidden candidate: %+v", e)
		}
	}
	// Empty query lists files; limit is honored.
	all, _ := QuickOpen(context.Background(), "", root, "", 3)
	if len(all) != 3 {
		t.Fatalf("limit = %d", len(all))
	}
	if _, err := QuickOpen(context.Background(), "", root, "x", 0); err != nil {
		t.Fatal(err)
	}
	// Fuzzy subsequence match on the basename (rdm -> README.md).
	fz, _ := QuickOpen(context.Background(), "", root, "rdm", 50)
	found := false
	for _, e := range fz {
		if e.Path == "docs/README.md" {
			found = true
		}
	}
	if !found {
		t.Fatalf("fuzzy match missed docs/README.md: %+v", fz)
	}
}

func TestOutlineForTypeScriptGoPythonAndMarkdown(t *testing.T) {
	root := ideFixture(t)
	nodes, err := Outline("", root, "src/app.ts")
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]OutlineNode{}
	for _, n := range nodes {
		kinds[n.Name] = n
	}
	if kinds["greet"].Kind != "function" || kinds["greet"].Line != 1 || kinds["App"].Kind != "class" || kinds["Shape"].Kind != "interface" || kinds["MAX"].Kind != "const" {
		t.Fatalf("ts outline = %+v", nodes)
	}
	goFile := filepath.Join(root, "main.go")
	os.WriteFile(goFile, []byte("package main\n\ntype Server struct{}\ntype Handler interface{}\ntype ID string\n\nfunc New() *Server { return nil }\nfunc (s *Server) Run() {}\nconst Port = 8080\n\nfunc main() {}\n"), 0o644)
	nodes, _ = Outline("", root, "main.go")
	got := map[string]OutlineNode{}
	for _, n := range nodes {
		got[n.Name+"("+n.Kind+")"] = n
	}
	for _, want := range []string{"Server(struct)", "Handler(interface)", "ID(type)", "New(function)", "Run(method)", "Port(const)"} {
		if _, ok := got[want]; !ok {
			t.Fatalf("go outline missing %s: %+v", want, nodes)
		}
	}
	pyFile := filepath.Join(root, "s.py")
	os.WriteFile(pyFile, []byte("import os\n\nclass Foo:\n    pass\n\nasync def bar():\n    pass\n\nLIMIT = 3\n"), 0o644)
	nodes, _ = Outline("", root, "s.py")
	if len(nodes) != 3 || nodes[0].Kind != "class" || nodes[1].Kind != "function" || nodes[2].Kind != "const" {
		t.Fatalf("py outline = %+v", nodes)
	}
	nodes, _ = Outline("", root, "docs/README.md")
	if len(nodes) != 4 || nodes[0].Name != "Title" || nodes[0].Depth != 0 || nodes[2].Name != "Sub" || nodes[2].Depth != 2 || nodes[2].Line != 7 {
		t.Fatalf("md outline = %+v", nodes)
	}
	// Unknown extensions yield an empty outline rather than an error.
	os.WriteFile(filepath.Join(root, "data.txt"), []byte("nothing here\n"), 0o644)
	if nodes, err := Outline("", root, "data.txt"); err != nil || len(nodes) != 0 {
		t.Fatalf("txt outline = %+v %v", nodes, err)
	}
	// Secrets, real binaries, directories and traversal are refused.
	if _, err := Outline("", root, ".env"); err == nil || err.(*proto.Error).Code != proto.CodeSensitiveBlocked {
		t.Fatalf(".env outline: %v", err)
	}
	os.WriteFile(filepath.Join(root, "blob.bin"), []byte{0, 1, 2, 0}, 0o644)
	if _, err := Outline("", root, "blob.bin"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("binary outline: %v", err)
	}
	if _, err := Outline("", root, "src"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("dir outline: %v", err)
	}
	if _, err := Outline("", root, "../escape"); err == nil {
		t.Fatal("traversal outline should fail")
	}
	if _, err := Outline("", root, "nope.ts"); err == nil || err.(*proto.Error).Code != proto.CodeNotFound {
		t.Fatalf("missing outline: %v", err)
	}
}

func TestOwnerConfigReadWrite(t *testing.T) {
	home := t.TempDir()
	proj := filepath.Join(home, "proj")
	ssh := filepath.Join(home, ".ssh")
	for _, d := range []string{proj, ssh} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	envPath := filepath.Join(proj, ".env")
	os.WriteFile(envPath, []byte("A=1\n"), 0o600)
	sshConfig := filepath.Join(ssh, "config")
	os.WriteFile(sshConfig, []byte("Host box\n  HostName 10.0.0.2\n"), 0o600)
	os.WriteFile(filepath.Join(ssh, "id_rsa"), []byte("PRIVATE"), 0o600)

	// Owner can read .env and ~/.ssh/config...
	if c, err := ReadOwnerConfig(envPath); err != nil || c != "A=1\n" {
		t.Fatalf("read .env: %q %v", c, err)
	}
	if _, err := ReadOwnerConfig(sshConfig); err != nil {
		t.Fatalf("read ssh config: %v", err)
	}
	// ...but never private keys, other secrets, or system paths.
	if _, err := ReadOwnerConfig(filepath.Join(ssh, "id_rsa")); err == nil || err.(*proto.Error).Code != proto.CodeSensitiveBlocked {
		t.Fatalf("id_rsa: %v", err)
	}
	if _, err := ReadOwnerConfig(filepath.Join(home, ".netrc")); err == nil || err.(*proto.Error).Code != proto.CodeSensitiveBlocked {
		t.Fatalf(".netrc: %v", err)
	}
	if _, err := ReadOwnerConfig("/etc/shadow"); err == nil || err.(*proto.Error).Code != proto.CodeForbidden {
		t.Fatalf("/etc/shadow: %v", err)
	}
	if _, err := ReadOwnerConfig(proj); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("dir: %v", err)
	}

	// Write with optimistic concurrency.
	st, _ := os.Stat(envPath)
	if err := WriteOwnerConfig(envPath, "A=2\n", st.ModTime().UnixMilli()+1); err == nil || err.(*proto.Error).Code != proto.CodeBusy {
		t.Fatalf("stale mtime: %v", err)
	}
	if err := WriteOwnerConfig(envPath, "A=2\nB=3\n", st.ModTime().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(envPath); string(b) != "A=2\nB=3\n" {
		t.Fatalf("write = %q", b)
	}
	if info, _ := os.Stat(envPath); info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %v", info.Mode())
	}
	// Creating a new project .env is allowed; creating new files in ~/.ssh is not.
	if err := WriteOwnerConfig(filepath.Join(proj, ".env.staging"), "X=1\n", 0); err != nil {
		t.Fatalf("create .env.staging: %v", err)
	}
	if err := WriteOwnerConfig(filepath.Join(ssh, "config"), "Host x\n", 0); err != nil {
		t.Fatalf("rewrite ssh config: %v", err)
	}
	if err := WriteOwnerConfig(filepath.Join(ssh, "newfile"), "x", 0); err == nil || err.(*proto.Error).Code != proto.CodeSensitiveBlocked {
		t.Fatalf("create in .ssh: %v", err)
	}
	// Symlinks are never written through.
	link := filepath.Join(proj, ".env.dev")
	os.Symlink(filepath.Join(home, "target"), link)
	if err := WriteOwnerConfig(link, "x", 0); err == nil || err.(*proto.Error).Code != proto.CodeForbidden {
		t.Fatalf("symlink write: %v", err)
	}
	if err := WriteOwnerConfig(envPath, "a\x00b", 0); err == nil || err.(*proto.Error).Code != proto.CodeUnsafeText {
		t.Fatalf("null byte: %v", err)
	}
	if err := WriteOwnerConfig("/etc/sudoers", "x", 0); err == nil || err.(*proto.Error).Code != proto.CodeForbidden {
		t.Fatalf("/etc/sudoers write: %v", err)
	}
}
