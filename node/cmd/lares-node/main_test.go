package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestServeDevHostGitFlag(t *testing.T) {
	if os.Getenv("LARES_TEST_SERVE_GIT_FLAG") == "1" {
		os.Args = []string{"lares-node", "serve", "--stdio", "--enable-dev-host-git"}
		main()
		return
	}
	t.Setenv("LARES_TEST_SERVE_GIT_FLAG", "1")
	t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", "0")
	t.Setenv("LARES_NODE_EXECUTOR", "native")
	t.Setenv("PATH", t.TempDir())
	out, err := exec.Command(os.Args[0], "-test.run=^TestServeDevHostGitFlag$").Output()
	if err != nil {
		t.Fatal(err)
	}
	var hello struct {
		Event string
		Data  struct{ Capabilities []string }
	}
	if err := json.NewDecoder(bytes.NewReader(out)).Decode(&hello); err != nil {
		t.Fatal(err)
	}
	if hello.Event != "hello" || !slices.Contains(hello.Data.Capabilities, "dev_host_git") {
		t.Fatalf("stdio opt-in missing in hello: %+v", hello)
	}
}

func TestSelfUpdateSuccessAndAtomicTarget(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	payload := []byte("lares-node-binary-v0.1.0")
	sumBytes := sha256.Sum256(payload)
	wantSum := hex.EncodeToString(sumBytes[:])

	srcPath := filepath.Join(t.TempDir(), "lares-node-new")
	if err := os.WriteFile(srcPath, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	dst, err := selfUpdate(srcPath, strings.ToUpper(wantSum))
	if err != nil {
		t.Fatalf("selfUpdate failed: %v", err)
	}

	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	binDir := filepath.Join(home, ".local", "share", "lares-node", "bin")
	wantDst := filepath.Join(binDir, "lares-node-"+wantSum[:12]+ext)
	if dst != wantDst {
		t.Fatalf("dst = %q, want %q", dst, wantDst)
	}

	gotBytes, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("read dst: %v", err)
	}
	if string(gotBytes) != string(payload) {
		t.Fatalf("dst content = %q, want %q", gotBytes, payload)
	}

	currentPath := filepath.Join(binDir, "current"+ext)
	target, err := os.Readlink(currentPath)
	if err != nil {
		t.Fatalf("readlink current: %v", err)
	}
	if target != filepath.Base(dst) {
		t.Fatalf("current symlink target = %q, want %q", target, filepath.Base(dst))
	}

	// Ensure no leftover temporary staging files remain in binDir.
	entries, err := os.ReadDir(binDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".incoming-") || strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("unexpected leftover temp file: %s", e.Name())
		}
	}
}

func TestSelfUpdateSHA256MismatchRejection(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	payload := []byte("corrupted-binary")
	srcPath := filepath.Join(t.TempDir(), "lares-node-bad")
	if err := os.WriteFile(srcPath, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	wrongSum := strings.Repeat("0", 64)
	_, err := selfUpdate(srcPath, wrongSum)
	if err == nil || !strings.Contains(err.Error(), "sha256 mismatch") {
		t.Fatalf("expected sha256 mismatch error, got: %v", err)
	}

	binDir := filepath.Join(home, ".local", "share", "lares-node", "bin")
	entries, err := os.ReadDir(binDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected empty binDir on mismatch, found %d entries", len(entries))
	}
}

func TestInstallSelfUpdateWindowsFallbackAndSuffix(t *testing.T) {
	payload := []byte("lares-node-windows-binary")
	sumBytes := sha256.Sum256(payload)
	wantSum := hex.EncodeToString(sumBytes[:])

	srcPath := filepath.Join(t.TempDir(), "lares-node.exe")
	if err := os.WriteFile(srcPath, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	binDir := filepath.Join(t.TempDir(), "bin")
	symlinkErr := errors.New("A required privilege is not held by the client")
	dst, err := installSelfUpdate(srcPath, wantSum, binDir, "windows", func(string, string) error {
		return symlinkErr
	})
	if err != nil {
		t.Fatalf("installSelfUpdate windows fallback failed: %v", err)
	}

	wantDst := filepath.Join(binDir, "lares-node-"+wantSum[:12]+".exe")
	if dst != wantDst {
		t.Fatalf("dst = %q, want %q", dst, wantDst)
	}

	currentExe := filepath.Join(binDir, "current.exe")
	gotCurrent, err := os.ReadFile(currentExe)
	if err != nil {
		t.Fatalf("read current.exe: %v", err)
	}
	if string(gotCurrent) != string(payload) {
		t.Fatalf("current.exe content = %q, want %q", gotCurrent, payload)
	}

	if _, err := os.Stat(currentExe + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("expected no leftover current.exe.tmp, err=%v", err)
	}

	// Verify symlink failure on non-windows remains fatal.
	unixBinDir := filepath.Join(t.TempDir(), "unix-bin")
	if _, err := installSelfUpdate(srcPath, wantSum, unixBinDir, "linux", func(string, string) error {
		return symlinkErr
	}); err == nil || !strings.Contains(err.Error(), "symlink:") {
		t.Fatalf("expected symlink error on linux, got: %v", err)
	}
}
