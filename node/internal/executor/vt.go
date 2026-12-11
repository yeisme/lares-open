package executor

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

// vt is a deliberately small VT100/xterm subset screen model, good enough to
// reconstruct what a CLI TUI shows: printable text (UTF-8, wide chars),
// CR/LF/BS/TAB, cursor moves (CUU/CUD/CUF/CUB/CNL/CPL/CHA/CUP/VPA), erase
// (ED/EL/ECH), insert/delete line/char, scroll region + SU/SD, alt screen
// (?47/?1047/?1049), save/restore cursor, and SGR (kept verbatim for ansi).
// Everything else (modes, mouse, OSC titles, DCS) is parsed and ignored.
// It has no locking; the caller serialises access.
type cell struct {
	r   rune // 0 = blank, -1 = right half of a wide char
	pen string
}

type sline struct{ text, ansi string }

const maxScrollback = 5000

type vt struct {
	rows, cols int
	main, alt  [][]cell
	g          [][]cell // active grid
	altOn      bool
	x, y       int
	wrap       bool // pending wrap
	pen        string
	top, bot   int // scroll region, inclusive
	sx, sy     int
	scroll     []sline

	st   int
	buf  []byte // utf-8 carry or CSI bytes
	priv byte
}

const (
	stGround = iota
	stEsc
	stCSI
	stOSC
	stOSCEsc
	stSkip1 // ESC ( ) # etc: swallow one byte
)

func newVT(rows, cols int) *vt {
	v := &vt{rows: rows, cols: cols, bot: rows - 1}
	v.main, v.alt = v.blank(), v.blank()
	v.g = v.main
	return v
}

func (v *vt) blank() [][]cell {
	g := make([][]cell, v.rows)
	for i := range g {
		g[i] = make([]cell, v.cols)
	}
	return g
}

func (v *vt) clampX() {
	if v.x < 0 {
		v.x = 0
	}
	if v.x >= v.cols {
		v.x = v.cols - 1
	}
}
func (v *vt) clampY() {
	if v.y < 0 {
		v.y = 0
	}
	if v.y >= v.rows {
		v.y = v.rows - 1
	}
}

func (v *vt) clearRow(y int) {
	for i := range v.g[y] {
		v.g[y][i] = cell{}
	}
}

func (v *vt) scrollUp(n int) {
	for ; n > 0; n-- {
		if !v.altOn && v.top == 0 {
			t, a := renderRow(v.g[0])
			v.scroll = append(v.scroll, sline{t, a})
			if len(v.scroll) > maxScrollback+500 {
				v.scroll = append([]sline(nil), v.scroll[len(v.scroll)-maxScrollback:]...)
			}
		}
		row := v.g[v.top]
		copy(v.g[v.top:v.bot], v.g[v.top+1:v.bot+1])
		v.g[v.bot] = row
		v.clearRow(v.bot)
	}
}

func (v *vt) scrollDown(n int) {
	for ; n > 0; n-- {
		row := v.g[v.bot]
		copy(v.g[v.top+1:v.bot+1], v.g[v.top:v.bot])
		v.g[v.top] = row
		v.clearRow(v.top)
	}
}

func (v *vt) lineFeed() {
	if v.y == v.bot {
		v.scrollUp(1)
	} else if v.y < v.rows-1 {
		v.y++
	}
}

func runeWidth(r rune) int {
	switch {
	case r < 0x300:
		return 1
	case r >= 0x300 && r <= 0x36F, r >= 0x200B && r <= 0x200F, r == 0xFE0F, r == 0x20E3:
		return 0
	case r >= 0x1100 && r <= 0x115F, r >= 0x2E80 && r <= 0xA4CF, r >= 0xAC00 && r <= 0xD7A3,
		r >= 0xF900 && r <= 0xFAFF, r >= 0xFE30 && r <= 0xFE6F, r >= 0xFF00 && r <= 0xFF60,
		r >= 0xFFE0 && r <= 0xFFE6, r >= 0x1F300 && r <= 0x1F64F, r >= 0x1F900 && r <= 0x1F9FF,
		r >= 0x20000 && r <= 0x3FFFD:
		return 2
	}
	return 1
}

func (v *vt) put(r rune) {
	w := runeWidth(r)
	if w == 0 {
		return
	}
	if v.wrap || (w == 2 && v.x == v.cols-1) {
		v.x = 0
		v.wrap = false
		v.lineFeed()
	}
	v.g[v.y][v.x] = cell{r, v.pen}
	if w == 2 && v.x+1 < v.cols {
		v.g[v.y][v.x+1] = cell{-1, v.pen}
	}
	v.x += w
	if v.x >= v.cols {
		v.x = v.cols - 1
		v.wrap = true
	}
}

// Write feeds raw terminal output into the model.
func (v *vt) Write(p []byte) {
	for _, b := range p {
		v.feed(b)
	}
}

func (v *vt) feed(b byte) {
	switch v.st {
	case stGround:
		if len(v.buf) > 0 || b >= 0x80 {
			v.buf = append(v.buf, b)
			if !utf8.FullRune(v.buf) {
				return
			}
			r, _ := utf8.DecodeRune(v.buf)
			v.buf = v.buf[:0]
			v.put(r)
			return
		}
		switch {
		case b == 0x1b:
			v.st = stEsc
		case b == '\n', b == 0x0b, b == 0x0c:
			v.wrap = false
			v.lineFeed()
		case b == '\r':
			v.x, v.wrap = 0, false
		case b == 0x08:
			v.wrap = false
			if v.x > 0 {
				v.x--
			}
		case b == '\t':
			v.wrap = false
			v.x = (v.x/8 + 1) * 8
			v.clampX()
		case b >= 0x20 && b != 0x7f:
			v.put(rune(b))
		}
	case stEsc:
		v.st = stGround
		switch b {
		case '[':
			v.st, v.buf, v.priv = stCSI, v.buf[:0], 0
		case ']', 'P', '_', '^', 'X':
			v.st = stOSC
		case '(', ')', '*', '+', '#', '%':
			v.st = stSkip1
		case '7':
			v.sx, v.sy = v.x, v.y
		case '8':
			v.x, v.y, v.wrap = v.sx, v.sy, false
			v.clampX()
			v.clampY()
		case 'M':
			if v.y == v.top {
				v.scrollDown(1)
			} else if v.y > 0 {
				v.y--
			}
		case 'D':
			v.lineFeed()
		case 'E':
			v.x, v.wrap = 0, false
			v.lineFeed()
		case 'c':
			*v = *newVT(v.rows, v.cols)
		}
	case stSkip1:
		v.st = stGround
	case stOSC:
		if b == 0x07 {
			v.st = stGround
		} else if b == 0x1b {
			v.st = stOSCEsc
		}
	case stOSCEsc:
		v.st = stGround
		if b != '\\' && b == 0x1b { // ESC ESC: stay
			v.st = stOSCEsc
		}
	case stCSI:
		switch {
		case b >= 0x30 && b <= 0x3f, b >= 0x20 && b <= 0x2f:
			if len(v.buf) == 0 && (b == '?' || b == '>' || b == '<' || b == '=') {
				v.priv = b
				return
			}
			if len(v.buf) < 64 {
				v.buf = append(v.buf, b)
			}
		case b >= 0x40 && b <= 0x7e:
			v.st = stGround
			v.csi(b, string(v.buf))
			v.buf = v.buf[:0]
		default:
			v.st = stGround
			v.buf = v.buf[:0]
		}
	}
}

func parseParams(s string) []int {
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ";")
	out := make([]int, len(parts))
	for i, p := range parts {
		p = strings.TrimRight(p, " ")
		if j := strings.IndexByte(p, ':'); j >= 0 {
			p = p[:j]
		}
		out[i], _ = strconv.Atoi(p)
	}
	return out
}

func arg(ps []int, i, def int) int {
	if i < len(ps) && ps[i] > 0 {
		return ps[i]
	}
	return def
}

func (v *vt) csi(final byte, raw string) {
	ps := parseParams(raw)
	if v.priv != 0 {
		if v.priv == '?' && (final == 'h' || final == 'l') {
			on := final == 'h'
			for _, p := range ps {
				if p == 47 || p == 1047 || p == 1049 {
					v.setAlt(on, p == 1049)
				}
			}
		}
		return
	}
	n := arg(ps, 0, 1)
	v.wrap = false
	switch final {
	case 'A':
		v.y -= n
		v.clampY()
	case 'B', 'e':
		v.y += n
		v.clampY()
	case 'C', 'a':
		v.x += n
		v.clampX()
	case 'D':
		v.x -= n
		v.clampX()
	case 'E':
		v.y += n
		v.x = 0
		v.clampY()
	case 'F':
		v.y -= n
		v.x = 0
		v.clampY()
	case 'G', '`':
		v.x = n - 1
		v.clampX()
	case 'd':
		v.y = n - 1
		v.clampY()
	case 'H', 'f':
		v.y, v.x = arg(ps, 0, 1)-1, arg(ps, 1, 1)-1
		v.clampX()
		v.clampY()
	case 'J':
		switch arg(ps, 0, 0) {
		case 0:
			v.eraseRow(v.y, v.x, v.cols)
			for y := v.y + 1; y < v.rows; y++ {
				v.clearRow(y)
			}
		case 1:
			for y := 0; y < v.y; y++ {
				v.clearRow(y)
			}
			v.eraseRow(v.y, 0, v.x+1)
		case 2, 3:
			for y := 0; y < v.rows; y++ {
				v.clearRow(y)
			}
			if arg(ps, 0, 0) == 3 {
				v.scroll = nil
			}
		}
	case 'K':
		switch arg(ps, 0, 0) {
		case 0:
			v.eraseRow(v.y, v.x, v.cols)
		case 1:
			v.eraseRow(v.y, 0, v.x+1)
		case 2:
			v.clearRow(v.y)
		}
	case 'X':
		v.eraseRow(v.y, v.x, v.x+n)
	case 'L':
		if v.y >= v.top && v.y <= v.bot {
			t := v.top
			v.top = v.y
			v.scrollDown(n)
			v.top = t
		}
	case 'M':
		if v.y >= v.top && v.y <= v.bot {
			t := v.top
			v.top = v.y
			keep := v.altOn
			v.altOn = true // deleted lines are not scrollback
			v.scrollUp(n)
			v.altOn = keep
			v.top = t
		}
	case '@':
		row := v.g[v.y]
		for i := 0; i < n && v.x < v.cols; i++ {
			copy(row[v.x+1:], row[v.x:v.cols-1])
			row[v.x] = cell{}
		}
	case 'P':
		row := v.g[v.y]
		if n > v.cols-v.x {
			n = v.cols - v.x
		}
		copy(row[v.x:], row[v.x+n:])
		for i := v.cols - n; i < v.cols; i++ {
			row[i] = cell{}
		}
	case 'S':
		keep := v.altOn
		v.altOn = true
		v.scrollUp(n)
		v.altOn = keep
	case 'T':
		v.scrollDown(n)
	case 'r':
		t, b := arg(ps, 0, 1)-1, arg(ps, 1, v.rows)-1
		if t >= 0 && b < v.rows && t < b {
			v.top, v.bot = t, b
		} else {
			v.top, v.bot = 0, v.rows-1
		}
		v.x, v.y = 0, 0
	case 's':
		v.sx, v.sy = v.x, v.y
	case 'u':
		v.x, v.y = v.sx, v.sy
		v.clampX()
		v.clampY()
	case 'm':
		v.sgr(raw)
	}
}

func (v *vt) eraseRow(y, from, to int) {
	if to > v.cols {
		to = v.cols
	}
	for i := from; i < to; i++ {
		v.g[y][i] = cell{}
	}
}

func (v *vt) setAlt(on, save bool) {
	if on == v.altOn {
		return
	}
	if on {
		if save {
			v.sx, v.sy = v.x, v.y
		}
		v.alt = v.blank()
		v.g, v.altOn = v.alt, true
		v.top, v.bot = 0, v.rows-1
	} else {
		v.g, v.altOn = v.main, false
		v.top, v.bot = 0, v.rows-1
		if save {
			v.x, v.y = v.sx, v.sy
			v.clampX()
			v.clampY()
		}
	}
}

func (v *vt) sgr(raw string) {
	if raw == "" || strings.Trim(raw, "0;") == "" {
		v.pen = ""
		return
	}
	for strings.HasPrefix(raw, "0;") || strings.HasPrefix(raw, "00;") {
		v.pen = ""
		raw = raw[strings.IndexByte(raw, ';')+1:]
	}
	if v.pen == "" {
		v.pen = raw
	} else {
		v.pen += ";" + raw
	}
	if len(v.pen) > 160 { // keep only the latest changes
		v.pen = raw
	}
}

// renderRow returns the row as plain text and as ANSI (trailing blanks trimmed).
func renderRow(row []cell) (text, ansi string) {
	end := len(row)
	for end > 0 && (row[end-1].r == 0 && row[end-1].pen == "") {
		end--
	}
	var tb, ab strings.Builder
	cur := ""
	for _, c := range row[:end] {
		if c.r == -1 {
			continue
		}
		if c.pen != cur {
			if c.pen == "" {
				ab.WriteString("\x1b[0m")
			} else {
				ab.WriteString("\x1b[0;" + c.pen + "m")
			}
			cur = c.pen
		}
		r := c.r
		if r == 0 {
			r = ' '
		}
		tb.WriteRune(r)
		ab.WriteRune(r)
	}
	if cur != "" {
		ab.WriteString("\x1b[0m")
	}
	return strings.TrimRight(tb.String(), " "), ab.String()
}

// lines returns every line (scrollback then screen) with trailing blank
// screen rows removed.
func (v *vt) screenLines() []sline {
	out := make([]sline, v.rows)
	for i, row := range v.g {
		out[i].text, out[i].ansi = renderRow(row)
	}
	for len(out) > 0 && out[len(out)-1].text == "" && out[len(out)-1].ansi == "" {
		out = out[:len(out)-1]
	}
	return out
}

// Visible renders the current screen. ansi output starts with clear+home so a
// terminal emulator can paint it as a whole frame.
func (v *vt) Visible(ansi bool) string {
	ls := v.screenLines()
	var b strings.Builder
	if ansi {
		b.WriteString("\x1b[H\x1b[2J")
	}
	for i, l := range ls {
		if i > 0 {
			if ansi {
				b.WriteString("\r\n")
			} else {
				b.WriteByte('\n')
			}
		}
		if ansi {
			b.WriteString(l.ansi)
		} else {
			b.WriteString(l.text)
		}
	}
	return b.String()
}

// Resize updates the virtual terminal grid dimensions and preserves visible cells.
func (v *vt) Resize(rows, cols int) {
	if rows <= 0 || cols <= 0 || (rows == v.rows && cols == v.cols) {
		return
	}
	resizeGrid := func(old [][]cell) [][]cell {
		next := make([][]cell, rows)
		for y := 0; y < rows; y++ {
			next[y] = make([]cell, cols)
			if y < len(old) {
				n := cols
				if len(old[y]) < n {
					n = len(old[y])
				}
				copy(next[y][:n], old[y][:n])
			}
		}
		return next
	}
	v.main = resizeGrid(v.main)
	v.alt = resizeGrid(v.alt)
	if v.altOn {
		v.g = v.alt
	} else {
		v.g = v.main
	}
	v.rows, v.cols = rows, cols
	v.top, v.bot = 0, rows-1
	v.wrap = false
	v.clampX()
	v.clampY()
}

// Recent renders the last n lines of scrollback+screen (alt screen has no
// scrollback, so it returns the screen).
func (v *vt) Recent(n int, ansi bool) string {
	all := v.screenLines()
	if !v.altOn {
		all = append(append([]sline(nil), v.scroll...), all...)
	}
	if n <= 0 {
		n = 200
	}
	if len(all) > n {
		all = all[len(all)-n:]
	}
	parts := make([]string, len(all))
	for i, l := range all {
		if ansi {
			parts[i] = l.ansi
		} else {
			parts[i] = l.text
		}
	}
	return strings.Join(parts, "\n")
}
