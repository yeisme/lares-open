// Package quota reads explicit local quota observations. It never exports source text.
package quota

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"time"

	"lares/node/internal/proto"
)

type provider struct {
	root, name, cli string
}

var providers = []provider{
	{".codex/sessions", "openai", "codex"},
	{".claude", "anthropic", "claude"},
	{".pi", "pi", "pi"},
	{".gemini", "google", "gemini"},
}

// Read returns accounts discoverable from quota snapshots and session logs.
// A hostname can itself contain a person's name or email address.
func Read(home, hostname string) []proto.QuotaAccount {
	accounts := []proto.QuotaAccount{}
	if home == "" {
		return accounts
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		return accounts
	}
	defer root.Close()
	host := sha256.Sum256([]byte(hostname))
	for _, p := range providers {
		for _, file := range recentFiles(root.FS(), p) {
			if windows := readFile(root, file, p.cli); len(windows) > 0 {
				accounts = append(accounts, proto.QuotaAccount{
					Provider: p.name, AccountLabel: p.cli + "@" + hex.EncodeToString(host[:8]), Windows: windows,
				})
				break
			}
		}
	}
	return accounts
}

func recentFiles(fsys fs.FS, p provider) []string {
	type candidate struct {
		path string
		time time.Time
	}
	var files []candidate
	_ = fs.WalkDir(fsys, p.root, func(file string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if file != p.root {
				// Skip trees that can never hold a quota record: tool caches, IDE/agent
				// scratch state (e.g. ~/.gemini/antigravity-cli with 150k+ files), VCS
				// internals and plugin directories. Keeps the probe bounded on busy homes.
				switch d.Name() {
				case "node_modules", "extensions", "plugins", ".git", ".ssh", "skills", "tools", "file-history", "worktrees", "backups",
					"antigravity-cli", "antigravity", "antigravity-ide", "antigravity-backup", "tmp", "cache", "history", "downloads", "paste-cache", "shell-snapshots", "debug":
					return fs.SkipDir
				}
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		// Never open auth/config JSON, source code, or arbitrary workspace files.
		switch d.Name() {
		case "quota.json", "usage.json", "rate-limits.json", "rate_limits.json":
		default:
			if path.Ext(file) != ".jsonl" {
				return nil
			}
		}
		if info, err := d.Info(); err == nil {
			files = append(files, candidate{file, info.ModTime()})
		}
		return nil
	})
	sort.SliceStable(files, func(i, j int) bool { return files[i].time.After(files[j].time) })
	var paths []string
	for _, f := range files[:min(len(files), 30)] {
		paths = append(paths, f.path)
	}
	return paths
}

const maxBytes = 4 << 20

func readFile(root *os.Root, file, cli string) []proto.QuotaWindow {
	f, err := root.Open(file)
	if err != nil {
		return nil
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return nil
	}
	if path.Ext(file) == ".json" {
		if st.Size() > maxBytes {
			return nil
		}
		b, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
		if err != nil || len(b) > maxBytes {
			return nil
		}
		return parseRecord(b, cli)
	}
	// Start one byte before the tail so the first complete line is preserved.
	offset := max(int64(0), st.Size()-maxBytes)
	if offset > 0 {
		offset--
	}
	r := bufio.NewReader(io.NewSectionReader(f, offset, st.Size()-offset))
	if st.Size() > maxBytes {
		_, _ = r.ReadBytes('\n')
	}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 8192), maxBytes+1)
	var last []proto.QuotaWindow
	for sc.Scan() {
		// Most lines in a session contain only chat content.
		line := sc.Bytes()
		if !bytes.Contains(line, []byte("rate_limit")) && !bytes.Contains(line, []byte("quota")) &&
			!bytes.Contains(line, []byte("buckets")) && !bytes.Contains(line, []byte("windows")) &&
			!bytes.Contains(line, []byte("utilization")) && !bytes.Contains(line, []byte("used_percent")) {
			continue
		}
		if w := parseRecord(line, cli); len(w) > 0 {
			last = w
		}
	}
	return last
}
