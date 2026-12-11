package executor

import (
	"regexp"
	"strings"

	"lares/node/internal/proto"
)

// blockedPatterns is the whole list of "waiting for approval" prompts the
// native executor recognises (matched case-insensitively against the last
// non-empty lines of the visible screen). Keep it small: a miss only means
// the agent shows as working/idle, never a false claim.
var blockedPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)[\(\[](y/n|yes/no|y/N|Y/n)[\)\]]`),                                            // generic (y/n) [y/N]
	regexp.MustCompile(`(?i)\bdo you want to (proceed|make this edit|create|run|allow|apply|continue)\b`), // Claude Code
	regexp.MustCompile(`(?i)\bwould you like to run the following command\b`),                             // Codex
	regexp.MustCompile(`(?i)\ballow (this|once|always|command)\b`),                                        // Codex/Claude/opencode
	regexp.MustCompile(`(?i)\bapprove (this|the|once|all)\b`),                                             // approve-style prompts
	regexp.MustCompile(`(?i)\bpress enter to confirm\b`),                                                  // Codex confirmations
}

const blockedTailLines = 12

// looksBlocked reports whether the tail of a visible text screen shows one of
// blockedPatterns.
func looksBlocked(screen string) bool {
	lines := strings.Split(screen, "\n")
	var tail []string
	for i := len(lines) - 1; i >= 0 && len(tail) < blockedTailLines; i-- {
		if strings.TrimSpace(lines[i]) != "" {
			tail = append(tail, lines[i])
		}
	}
	joined := strings.Join(tail, "\n")
	for _, re := range blockedPatterns {
		if re.MatchString(joined) {
			return true
		}
	}
	return false
}

var namedKeys = map[string]string{
	"enter": "\r", "return": "\r", "esc": "\x1b", "escape": "\x1b", "tab": "\t",
	"shift-tab": "\x1b[Z", "up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D",
	"backspace": "\x7f", "space": " ", "delete": "\x1b[3~", "home": "\x1b[H", "end": "\x1b[F",
	"pageup": "\x1b[5~", "pagedown": "\x1b[6~",
	"ctrl-c": "\x03", "ctrl-d": "\x04", "ctrl-z": "\x1a", "ctrl-l": "\x0c",
}

func keyBytes(k string) (string, error) {
	k = strings.ToLower(strings.TrimSpace(k))
	if s, ok := namedKeys[k]; ok {
		return s, nil
	}
	if strings.HasPrefix(k, "ctrl-") && len(k) == 6 && k[5] >= 'a' && k[5] <= 'z' {
		return string(rune(k[5] - 'a' + 1)), nil
	}
	if strings.HasPrefix(k, "c-") && len(k) == 3 && k[2] >= 'a' && k[2] <= 'z' {
		return string(rune(k[2] - 'a' + 1)), nil
	}
	return "", proto.Errf(proto.CodeInvalidArgument, "unknown key: "+k)
}
