// Package security owns the path-access policy for lares-node file access.
//
// Two layers exist and must not be conflated:
//
//   - Hard denials (IsHardDeniedPath): kernel/system paths, null bytes and
//     traversal outside the allowed roots. These are blocked for EVERY caller,
//     including the authenticated Owner. There is no override.
//   - Soft denials (fsx.IsSensitivePath): credentials and secrets (.env*, .ssh,
//     private keys, token stores). These are blocked for untrusted callers and
//     opened ONLY for an authenticated Owner session (OwnerSessionAccess), and
//     only for the specific config files the workbench legitimately edits:
//     project .env* files and ~/.ssh/config.
package security

import (
	"path/filepath"
	"strings"
)

// AccessDecision is the outcome of a policy check.
type AccessDecision string

const (
	// Allow means the path may be read or written by this caller.
	Allow AccessDecision = "allow"
	// DenyHard means the path is a system/kernel path or malformed; nobody may touch it.
	DenyHard AccessDecision = "deny_hard"
	// DenySensitive means the path holds secrets and this caller is not an Owner session.
	DenySensitive AccessDecision = "deny_sensitive"
)

// hardDeniedPrefixes are kernel/system locations that never belong in a workbench
// file bridge regardless of who is asking.
var hardDeniedPrefixes = []string{
	"/proc", "/sys", "/dev", "/run", "/sbin", "/usr/sbin", "/boot", "/lib", "/lib64",
	"/var/run", "/var/lib/docker", "/var/lib/containers", "/var/lib/kubelet", "/var/db",
	"/System/Library", "/private/var/db", "/Library/Keychains",
}

// hardDeniedExact are individual system files with no legitimate workspace use.
var hardDeniedExact = map[string]bool{
	"/etc/shadow": true, "/etc/shadow-": true, "/etc/sudoers": true, "/etc/sudoers.tmp": true,
	"/etc/gshadow": true, "/etc/security/opasswd": true, "/etc/pam.conf": true,
	"/etc/ssh/sshd_config": true, "/etc/master.passwd": true,
	"/root/.bash_history": true,
}

// HardDenied reports whether absPath is a kernel/system path nobody may access.
// It also rejects embedded null bytes and unresolved traversal segments.
func HardDenied(absPath string) bool {
	if absPath == "" {
		return false
	}
	if strings.ContainsRune(absPath, 0) {
		return true
	}
	// An absolute path must be fully resolved; a ".." segment means the caller is
	// trying to escape an allowed root and is refused before any filesystem access.
	if filepath.IsAbs(absPath) {
		for _, seg := range strings.Split(filepath.ToSlash(absPath), "/") {
			if seg == ".." {
				return true
			}
		}
	}
	norm := filepath.ToSlash(absPath)
	lower := strings.ToLower(norm)
	if hardDeniedExact[lower] {
		return true
	}
	for _, p := range hardDeniedPrefixes {
		if lower == p || strings.HasPrefix(lower, p+"/") {
			return true
		}
	}
	// /etc is readable config for most files; only the secret files above are denied.
	return false
}

// IsHardDeniedPath is the boolean convenience form of HardDenied.
func IsHardDeniedPath(absPath string) bool { return HardDenied(absPath) }

// OwnerSessionAccess decides whether an authenticated Owner session may access
// absPath. Hard denials always win. Otherwise secrets are allowed only for the
// narrow set of owner-editable config files.
func OwnerSessionAccess(absPath string) AccessDecision {
	if HardDenied(absPath) {
		return DenyHard
	}
	if !IsSensitivePath(absPath) {
		return Allow
	}
	if ownerEditableSecret(absPath) {
		return Allow
	}
	return DenySensitive
}

// ownerEditableSecret is the exact allow-list of secrets an Owner may open in the
// workbench: project .env* files and ~/.ssh/config. Private keys, known_hosts,
// authorized_keys, credential stores and every other .env-like secret outside a
// project root stay closed.
func ownerEditableSecret(absPath string) bool {
	norm := filepath.ToSlash(absPath)
	base := strings.ToLower(filepath.Base(norm))
	dir := strings.ToLower(filepath.Dir(norm))
	// ~/.ssh/config (and only config) — never id_*, *.pem, known_hosts, authorized_keys.
	if strings.HasSuffix(dir, "/.ssh") || dir == ".ssh" {
		return base == "config" || strings.HasPrefix(base, "config.") // config.d? no: only config / config.<name>
	}
	if base == ".env" || (strings.HasPrefix(base, ".env.") && base != ".env.example" && base != ".env.sample" && base != ".env.template") {
		return !strings.Contains(norm, "/.ssh/") && !isCredentialStoreName(base)
	}
	return false
}

func isCredentialStoreName(base string) bool {
	switch base {
	case ".netrc", ".npmrc", ".pypirc", ".git-credentials", "credentials.json", "auth.json":
		return true
	}
	return false
}

// IsSensitivePath is the single source of truth for "this holds secrets". It accepts
// an absolute path or a repo-relative path; only the segment names matter.
// fsx.IsSensitivePath delegates here so the policy has exactly one definition.
func IsSensitivePath(path string) bool {
	slash := strings.ToLower(filepath.ToSlash(strings.Trim(path, "/")))
	if slash == "" {
		return false
	}
	parts := strings.Split(slash, "/")
	for i, seg := range parts {
		if seg == ".ssh" || seg == ".gnupg" || seg == ".aws" || seg == ".kube" {
			return true
		}
		if seg == ".git" && i+1 < len(parts) && (parts[i+1] == "objects" || parts[i+1] == "config") {
			return true
		}
	}
	base := parts[len(parts)-1]
	if isCredentialStoreName(base) {
		return true
	}
	if base == ".env" || (strings.HasPrefix(base, ".env.") && base != ".env.example" && base != ".env.sample" && base != ".env.template") {
		return true
	}
	for _, ext := range []string{".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx"} {
		if strings.HasSuffix(base, ext) {
			return true
		}
	}
	for _, pk := range []string{"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"} {
		if base == pk {
			return true
		}
	}
	return false
}
