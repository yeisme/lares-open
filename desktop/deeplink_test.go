package main

import (
	"context"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

func TestImportOpensPreview(t *testing.T) {
	intent, err := ParseDeepLink("lares://import?pack=pack_side_hustle_scout&ref=LARES-1234ABCD&share=slug")
	if err != nil || intent.PreviewHash() != "#/bots?importPack=pack_side_hustle_scout&ref=LARES-1234ABCD&share=slug" {
		t.Fatal(intent, err)
	}
}
func TestInvalidImportLinks(t *testing.T) {
	for _, raw := range []string{"http://import?pack=a", "lares://user@import?pack=a", "lares://import:443?pack=a", "lares://install?pack=a", "lares://import/?pack=a", "lares://import?pack=x&pack=y", "lares://import?pack=..%2Fx", "lares://import?ref=x", "lares://import?pack=x#secret", "lares://import?install=yes", "lares://import?pack=" + strings.Repeat("x", 81), strings.Repeat("a", 4097)} {
		if _, err := ParseDeepLink(raw); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
}
func TestImportSourceValidation(t *testing.T) {
	lookup := func(_ context.Context, _, host string) ([]netip.Addr, error) {
		ips := []netip.Addr{netip.MustParseAddr("8.8.8.8")}
		if host == "mixed.example" {
			ips = append(ips, netip.MustParseAddr("10.0.0.1"))
		}
		return ips, nil
	}
	for _, src := range []string{"http://example.org/p", "https://mixed.example/p", "https://localhost/p", "https://[::1]/", "https://[::ffff:192.168.4.2]/", "https://0x7f000001/", "https://127.1/", "https://example.org/%252e%252e/key", "https://user@example.org/a"} {
		if _, err := parseDeepLink("lares://import?source="+url.QueryEscape(src), lookup); err == nil {
			t.Errorf("accepted %q", src)
		}
	}
	src := "https://public.example/pack"
	v, err := parseDeepLink("lares://import?source="+url.QueryEscape(src), lookup)
	if err != nil || v.Source != src || !strings.HasPrefix(v.PreviewHash(), "#/bots?source=") {
		t.Fatal(v, err)
	}
}
