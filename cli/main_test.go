package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestMain runs the whole package against a throwaway home so no test can read,
// overwrite or stop the developer's own paired connector (config.json, control.json)
// on any platform.
func TestMain(m *testing.M) {
	home, e := os.MkdirTemp("", "kamakura-test-home-")
	if e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
	for k, v := range map[string]string{"HOME": home, "XDG_CONFIG_HOME": filepath.Join(home, ".config"), "AppData": filepath.Join(home, "AppData")} {
		_ = os.Setenv(k, v)
	}
	if dir, e := os.UserConfigDir(); e != nil || !strings.HasPrefix(dir, home) {
		fmt.Fprintf(os.Stderr, "refusing to run: config dir %q is outside the test home %q\n", dir, home)
		os.Exit(1)
	}
	code := m.Run()
	_ = os.RemoveAll(home)
	os.Exit(code)
}
