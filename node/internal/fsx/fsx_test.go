package fsx

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"lares/node/internal/proto"
)

func TestFsxListSearchReadAndSecurity(t *testing.T) {
	dir := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "src", "app.ts"), []byte("export const x = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env.example"), []byte("SECRET=\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(dir, "escape.txt")); err != nil {
		t.Fatal(err)
	}

	_, _, entries, _, err := List(context.Background(), dir, dir, "", true, 50)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(entries) < 3 {
		t.Fatalf("expected entries, got %d", len(entries))
	}

	// Search skips .env and finds app.ts
	_, hits, _, err := Search(context.Background(), dir, dir, "app", 20)
	if err != nil || len(hits) != 1 || hits[0].RelPath != "src/app.ts" {
		t.Fatalf("search unexpected: hits=%+v err=%v", hits, err)
	}

	// Normal read succeeds
	r, err := Read(dir, dir, "src/app.ts", 0, 1024)
	if err != nil || r.Encoding != "utf8" || r.Content != "export const x = 1;\n" {
		t.Fatalf("read app.ts: %+v err=%v", r, err)
	}

	// .env.example allowed, .env blocked
	if _, err := Read(dir, dir, ".env.example", 0, 1024); err != nil {
		t.Fatalf(".env.example should be readable: %v", err)
	}
	if _, err := Read(dir, dir, ".env", 0, 1024); err == nil || err.(*proto.Error).Code != proto.CodeSensitiveBlocked {
		t.Fatalf("expected sensitive_blocked for .env, got %v", err)
	}

	// Traversal and symlink escape blocked
	if _, err := Read(dir, dir, "../etc/passwd", 0, 1024); err == nil {
		t.Fatal("expected traversal error")
	}
	if _, err := Read(dir, dir, "escape.txt", 0, 1024); err == nil || err.(*proto.Error).Code != proto.CodeForbidden {
		t.Fatalf("expected forbidden symlink escape, got %v", err)
	}
}
