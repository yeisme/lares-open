package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type DeepLinkIntent struct {
	Pack, Source, Ref, Share string
}

func (intent DeepLinkIntent) PreviewHash() string {
	q := url.Values{}
	for k, v := range map[string]string{"importPack": intent.Pack, "source": intent.Source, "ref": intent.Ref, "share": intent.Share} {
		if v != "" {
			q.Set(k, v)
		}
	}
	return "#/bots?" + q.Encode()
}

var linkSlug = regexp.MustCompile("^[A-Za-z0-9_-]{1,80}$")
var hostnameLabel = regexp.MustCompile("^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$")
var legacyNumericIP = regexp.MustCompile("(?i)^(?:0x[0-9a-f]+|[0-9]+)(?:[.](?:0x[0-9a-f]+|[0-9]+)){0,3}$")
var errDeepLink = errors.New("invalid Lares import link")

type lookupIPs func(context.Context, string, string) ([]netip.Addr, error)

func safeAddress(a netip.Addr) bool {
	a = a.Unmap()
	return a.IsGlobalUnicast() && !a.IsPrivate() && !netip.MustParsePrefix("100.64.0.0/10").Contains(a)
}

func safeSource(raw string, lookup lookupIPs) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.Fragment != "" || strings.ContainsAny(raw, "\\\r\n\t") {
		return false
	}
	// Reject encoded separators/traversal even when a second URL decoder is used downstream.
	path := u.Path
	for i := 0; ; i++ {
		if strings.Contains(path, "\\") || strings.Contains("/"+path+"/", "/../") || strings.Contains("/"+path+"/", "/./") {
			return false
		}
		if !strings.Contains(path, "%") {
			break
		}
		if i == 3 {
			return false
		}
		path, err = url.PathUnescape(path)
		if err != nil {
			return false
		}
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if addr, err := netip.ParseAddr(host); err == nil {
		return safeAddress(addr)
	}
	if !strings.Contains(host, ".") || legacyNumericIP.MatchString(host) || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	for _, part := range strings.Split(host, ".") {
		if !hostnameLabel.MatchString(part) {
			return false
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ips, err := lookup(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if !safeAddress(ip) {
			return false
		}
	}
	return true
}

func ParseDeepLink(rawURL string) (DeepLinkIntent, error) {
	return parseDeepLink(rawURL, net.DefaultResolver.LookupNetIP)
}

func parseDeepLink(raw string, lookup lookupIPs) (DeepLinkIntent, error) {
	var intent DeepLinkIntent
	if len(raw) > 4096 || strings.Contains(raw, "#") {
		return intent, errDeepLink
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "lares" || u.Host != "import" || u.User != nil || u.Path != "" || u.Opaque != "" {
		return intent, errDeepLink
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return intent, errDeepLink
	}
	for k, values := range q {
		if len(values) != 1 || values[0] == "" {
			return DeepLinkIntent{}, errDeepLink
		}
		v := values[0]
		if k != "source" && !linkSlug.MatchString(v) {
			return DeepLinkIntent{}, errDeepLink
		}
		switch k {
		case "pack":
			intent.Pack = v
		case "ref":
			intent.Ref = v
		case "share":
			intent.Share = v
		case "source":
			if len(v) > 2048 || !safeSource(v, lookup) {
				return DeepLinkIntent{}, errDeepLink
			}
			intent.Source = v
		default:
			return DeepLinkIntent{}, errDeepLink
		}
	}
	if intent.Pack == "" && intent.Source == "" && intent.Share == "" {
		return DeepLinkIntent{}, errDeepLink
	}
	return intent, nil
}
