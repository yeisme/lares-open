package main

import (
	"fmt"
	"net/url"
	"strings"
)

const appOrigin = "mygo://localhost"
const csp = "default-src 'self'; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* wss://*; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; style-src 'self' 'unsafe-inline'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; script-src 'self' 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMjzQxwY7fN7M='"

type desktopConfig struct {
	startURL, apiOrigin, devOrigin, userData string
	apiLocked                                bool // PA_API_ORIGIN set: the server choice cannot change
}

func resolveConfig(getenv func(string) string, dev bool) (desktopConfig, error) {
	c := desktopConfig{startURL: appOrigin + "/", apiOrigin: "http://127.0.0.1:4319"}
	if value := getenv("PA_API_ORIGIN"); value != "" {
		u, err := url.Parse(value)
		if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			return c, fmt.Errorf("PA_API_ORIGIN must be an HTTP(S) origin without credentials, path or query")
		}
		c.apiOrigin, c.apiLocked = u.Scheme+"://"+u.Host, true
	}
	if dev {
		value := getenv("PA_DESKTOP_DEV_URL")
		if value == "" {
			value = getenv("MYGO_DEV_URL")
		}
		if value != "" {
			u, err := url.Parse(value)
			if err != nil || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") {
				return c, fmt.Errorf("PA_DESKTOP_DEV_URL must be a loopback HTTP(S) URL without credentials")
			}
			c.startURL, c.devOrigin = value, u.Scheme+"://"+u.Host
		}
	}
	return c, nil
}

func allowedOrigin(pageURL, devOrigin string) bool {
	u, err := url.Parse(pageURL)
	if err != nil || u.User != nil || u.Opaque != "" {
		return false
	}
	origin := strings.ToLower(u.Scheme + "://" + u.Host)
	return origin == appOrigin || origin == "http://mygo.localhost" || (devOrigin != "" && origin == strings.ToLower(devOrigin))
}
func allowedNavigation(raw, devOrigin string) bool { return allowedOrigin(raw, devOrigin) }
