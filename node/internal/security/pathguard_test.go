package security

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHardDeniedSystemPaths(t *testing.T) {
	denied := []string{
		"/etc/shadow", "/etc/shadow-", "/etc/sudoers", "/ETC/SUDOERS", "/etc/gshadow", "/etc/ssh/sshd_config",
		"/proc", "/proc/1/environ", "/proc/self/cmdline", "/sys", "/sys/kernel/notes", "/dev", "/dev/sda", "/run/secrets",
		"/var/run", "/boot/vmlinuz", "/lib/systemd",
		"/etc/passwd\x00shadow", "/etc/../shadow", "/home/user/../../etc/shadow",
	}
	for _, p := range denied {
		if !IsHardDeniedPath(p) {
			t.Errorf("%q should be hard denied", p)
		}
		if OwnerSessionAccess(p) != DenyHard {
			t.Errorf("%q: owner must never be allowed, got %s", p, OwnerSessionAccess(p))
		}
	}
	allowed := []string{
		"/etc/hosts", "/etc/passwd", "/etc/nginx/nginx.conf", "/Users/me/project/src/app.ts",
		"/home/me/proj/.env", "/home/me/.ssh/config", "relative/path.ts", "",
	}
	for _, p := range allowed {
		if IsHardDeniedPath(p) {
			t.Errorf("%q should not be hard denied", p)
		}
	}
}

func TestOwnerSessionAccessOpensOnlyOwnerConfigSecrets(t *testing.T) {
	home := t.TempDir()
	proj := filepath.Join(home, "code", "app")
	ssh := filepath.Join(home, ".ssh")
	for _, d := range []string{proj, filepath.Join(proj, "config"), ssh} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		path string
		want AccessDecision
	}{
		{filepath.Join(proj, ".env"), Allow},
		{filepath.Join(proj, ".env.local"), Allow},
		{filepath.Join(proj, "config", ".env.production"), Allow},
		{filepath.Join(proj, ".env.example"), Allow}, // not even sensitive
		{filepath.Join(ssh, "config"), Allow},
		{filepath.Join(ssh, "id_rsa"), DenySensitive},
		{filepath.Join(ssh, "id_ed25519"), DenySensitive},
		{filepath.Join(ssh, "known_hosts"), DenySensitive},
		{filepath.Join(ssh, "authorized_keys"), DenySensitive},
		{filepath.Join(ssh, "config.d", "x"), DenySensitive},
		{filepath.Join(home, ".aws", "credentials"), DenySensitive},
		{filepath.Join(home, ".netrc"), DenySensitive},
		{filepath.Join(home, "cert.pem"), DenySensitive},
		{filepath.Join(proj, "server.key"), DenySensitive},
		{filepath.Join(proj, "auth.json"), DenySensitive},
		{filepath.Join(proj, "src", "app.ts"), Allow},
		{filepath.Join(proj, ".git", "config"), DenySensitive},
	}
	for _, c := range cases {
		if got := OwnerSessionAccess(c.path); got != c.want {
			t.Errorf("OwnerSessionAccess(%q) = %s, want %s", c.path, got, c.want)
		}
	}
	// A ".env" name inside .ssh is never owner-editable.
	if got := OwnerSessionAccess(filepath.Join(ssh, ".env")); got != DenySensitive {
		t.Errorf(".ssh/.env = %s, want %s", got, DenySensitive)
	}
}

func TestIsSensitivePathAcceptsRelativeAndAbsolute(t *testing.T) {
	for _, p := range []string{".env", "config/.env.staging", "/a/b/.env", "x/.ssh/id_rsa", "keys/server.pem", ".npmrc", ".git/config"} {
		if !IsSensitivePath(p) {
			t.Errorf("%q should be sensitive", p)
		}
	}
	for _, p := range []string{".env.example", ".env.sample", ".env.template", "src/app.ts", ".github/workflows/ci.yml", ""} {
		if IsSensitivePath(p) {
			t.Errorf("%q should not be sensitive", p)
		}
	}
}
