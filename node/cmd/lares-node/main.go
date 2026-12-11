// Command lares-node is the per-machine daemon for Lares Fleet (lares.node.v1 over stdio).
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"lares/node/internal/executor"
	"lares/node/internal/herdr"
	"lares/node/internal/proto"
	"lares/node/internal/server"
)

var version = "0.1.0"

func usage() {
	fmt.Fprintln(os.Stderr, `usage:
  lares-node serve --stdio [--enable-dev-host-git]
  lares-node version
  lares-node doctor [--enable-dev-host-git]
  lares-node self-update --from <path> --sha256 <hex>`)
	os.Exit(2)
}

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	logger := log.New(os.Stderr, "lares-node: ", log.LstdFlags)
	switch os.Args[1] {
	case "version":
		_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"version": version, "protocol": proto.Protocol})
	case "serve", "doctor":
		s := newServer(logger)
		fs := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
		stdio := fs.Bool("stdio", false, "speak lares.node.v1 over stdin/stdout")
		fs.BoolVar(&s.DevHostGit, "enable-dev-host-git", s.DevHostGit, "enable worktree dispatch and Git RPCs")
		_ = fs.Parse(os.Args[2:])
		if os.Args[1] == "doctor" {
			_ = json.NewEncoder(os.Stdout).Encode(s.Hello(context.Background()))
			return
		}
		if !*stdio {
			fmt.Fprintln(os.Stderr, "serve requires --stdio (lares-node never listens on a port)")
			os.Exit(2)
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := s.Serve(ctx, os.Stdin, os.Stdout); err != nil {
			logger.Fatal(err)
		}
	case "self-update":
		fs := flag.NewFlagSet("self-update", flag.ExitOnError)
		from := fs.String("from", "", "path of the new binary")
		sum := fs.String("sha256", "", "expected sha256 (hex)")
		_ = fs.Parse(os.Args[2:])
		dst, err := selfUpdate(*from, *sum)
		if err != nil {
			logger.Fatal(err)
		}
		_ = json.NewEncoder(os.Stdout).Encode(map[string]string{"installed": dst})
	default:
		usage()
	}
}

func newServer(logger *log.Logger) *server.Server {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("LARES_NODE_EXECUTOR")))
	if mode == "native" {
		n := executor.NewNative()
		n.Logf = logger.Printf
		return server.New(version, n, logger)
	}
	h := herdr.New("")
	h.Logf = logger.Printf
	var ex executor.Executor = h
	if mode != "herdr" {
		n := executor.NewNative()
		n.Logf = logger.Printf
		ex = executor.NewHybrid(h, n)
	}
	return server.New(version, ex, logger)
}

func selfUpdate(from, want string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	bin := filepath.Join(home, ".local", "share", "lares-node", "bin")
	return installSelfUpdate(from, want, bin, runtime.GOOS, os.Symlink)
}

func installSelfUpdate(from, want, bin, goos string, symlinkFn func(string, string) error) (string, error) {
	want = strings.ToLower(strings.TrimSpace(want))
	if from == "" || len(want) != 64 {
		return "", fmt.Errorf("--from and a 64-hex --sha256 are required")
	}
	src, err := os.Open(from)
	if err != nil {
		return "", err
	}
	defer src.Close()
	if err := os.MkdirAll(bin, 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(bin, ".incoming-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmp, h), src); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if got != want {
		return "", fmt.Errorf("sha256 mismatch: got %s want %s", got, want)
	}
	if err := os.Chmod(tmp.Name(), 0o755); err != nil {
		return "", err
	}
	ext := ""
	if goos == "windows" {
		ext = ".exe"
	}
	dst := filepath.Join(bin, "lares-node-"+got[:12]+ext)
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return "", err
	}
	// Atomically repoint the `current` symlink (or copy on Windows if symlink creation is unprivileged).
	link := filepath.Join(bin, "current"+ext)
	lt := link + ".tmp"
	_ = os.Remove(lt)
	if symlinkFn == nil {
		symlinkFn = os.Symlink
	}
	if err := symlinkFn(filepath.Base(dst), lt); err != nil {
		if goos != "windows" {
			return "", fmt.Errorf("symlink: %w", err)
		}
		if copyErr := copyFileAtomic(dst, lt); copyErr != nil {
			_ = os.Remove(lt)
			return "", fmt.Errorf("windows fallback copy: %w", copyErr)
		}
	}
	if err := os.Rename(lt, link); err != nil {
		_ = os.Remove(lt)
		return "", err
	}
	return dst, nil
}

func copyFileAtomic(srcPath, dstPath string) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}
