package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func fakeDriver(t *testing.T, dir, name string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if e := os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755); e != nil {
		t.Fatal(e)
	}
	return p
}

func withDrivers(t *testing.T, candidates []string, trusted map[string]bool, versions map[string]string) {
	t.Helper()
	oc, ot, ov := installedDriverCandidates, trustedDriver, driverVersionOf
	t.Cleanup(func() { installedDriverCandidates, trustedDriver, driverVersionOf = oc, ot, ov })
	installedDriverCandidates = func() []string { return candidates }
	trustedDriver = func(p string) bool { return trusted[p] }
	driverVersionOf = func(p string) (string, error) { return versions[p], nil }
}

func TestSelectDriverPrefersTrustedInstalledDriver(t *testing.T) {
	// macOS temp dirs sit behind /var -> /private/var; candidates are compared after resolving links.
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	app, old, unsigned := fakeDriver(t, dir, "app"), fakeDriver(t, dir, "old"), fakeDriver(t, dir, "unsigned")
	link := filepath.Join(dir, "link")
	if e := os.Symlink(app, link); e != nil {
		t.Fatal(e)
	}
	withDrivers(t, []string{old, unsigned, link, app}, map[string]bool{app: true, old: true}, map[string]string{app: "0.38.0", old: "0.21.0", unsigned: "9.9.9"})
	d, e := selectDriver()
	if e != nil || d.Path != app || d.Source != "installed" || d.Version != "0.38.0" {
		t.Fatalf("want the signed 0.38 app through its symlink, got %+v %v", d, e)
	}
}

func TestSelectDriverFallsBackToBundled(t *testing.T) {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	unsigned, old := fakeDriver(t, dir, "unsigned"), fakeDriver(t, dir, "old")
	withDrivers(t, []string{unsigned, old}, map[string]bool{old: true}, map[string]string{unsigned: "9.9.9", old: "0.21.0"})
	if _, e := selectDriver(); e == nil {
		t.Fatal("no bundled driver installed: want an error, not an unsigned or outdated binary")
	}
	bundled, _ := path(filepath.Join("driver", "cua-driver"+exeSuffix()))
	if e := os.MkdirAll(filepath.Dir(bundled), 0o700); e != nil {
		t.Fatal(e)
	}
	fakeDriver(t, filepath.Dir(bundled), filepath.Base(bundled))
	d, e := selectDriver()
	if e != nil || d.Source != "bundled" || d.Path != bundled {
		t.Fatalf("want bundled fallback, got %+v %v", d, e)
	}
}

func TestCompareVersions(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want int
	}{{"0.38.0", "0.34.0", 1}, {"cua-driver 0.34.0", "0.34.0", 0}, {"0.9.0", "0.10.0", -1}, {"", "0.1.0", -1}} {
		if got := compareVersions(c.a, c.b); got != c.want {
			t.Errorf("compare(%q,%q)=%d want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestDriverArgsKeepPermissionsWithCuaApp(t *testing.T) {
	bundled := driverArgs(Driver{Source: "bundled"})
	if len(bundled) != 2 || bundled[1] != "--direct" {
		t.Fatalf("bundled driver must own its runtime, got %v", bundled)
	}
	if runtime.GOOS == "darwin" {
		if got := driverArgs(Driver{Source: "installed"}); len(got) != 1 || got[0] != "mcp" {
			t.Fatalf("installed app must proxy so macOS attributes access to CuaDriver, got %v", got)
		}
	}
}
