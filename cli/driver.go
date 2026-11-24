package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
)

// The driver gets Accessibility and Screen Recording, so kamakura only runs one it can vouch for: the
// pinned, checksum-verified copy from kamakura install-driver, or a Cua driver the owner installed
// themselves when macOS verifies it is signed by Cua (Developer ID team below) and it is at least
// the pinned version. An installed one wins when it qualifies, so Cua's own updates reach kamakura
// without a kamakura release; anything else falls back to the bundled copy.

const cuaTeamID = "YCK386LBJ7"

var cuaRequirement = `anchor apple generic and certificate leaf[subject.OU] = "` + cuaTeamID + `"`

// Overridden in tests.
var (
	installedDriverCandidates = defaultDriverCandidates
	trustedDriver             = codesignTrusted
	driverVersionOf           = runDriverVersion
)

func defaultDriverCandidates() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	out := []string{"/Applications/CuaDriver.app/Contents/MacOS/cua-driver"}
	if home, e := os.UserHomeDir(); e == nil {
		out = append(out, filepath.Join(home, "Applications", "CuaDriver.app", "Contents", "MacOS", "cua-driver"))
	}
	if p, e := exec.LookPath("cua-driver"); e == nil {
		out = append(out, p)
	}
	return out
}

func codesignTrusted(p string) bool {
	return exec.Command("/usr/bin/codesign", "--verify", "--strict", "-R="+cuaRequirement, p).Run() == nil
}

var versionPattern = regexp.MustCompile(`(\d+)\.(\d+)\.(\d+)`)

func runDriverVersion(p string) (string, error) {
	out, e := exec.Command(p, "--version").Output()
	if e != nil {
		return "", e
	}
	m := versionPattern.FindString(string(out))
	if m == "" {
		return "", errors.New("no version")
	}
	return m, nil
}

// compareVersions returns -1, 0 or 1; unparsable versions sort lowest.
func compareVersions(a, b string) int {
	pa, pb := versionPattern.FindStringSubmatch(a), versionPattern.FindStringSubmatch(b)
	if pa == nil || pb == nil {
		switch {
		case pa == nil && pb == nil:
			return 0
		case pa == nil:
			return -1
		}
		return 1
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(pa[i])
		y, _ := strconv.Atoi(pb[i])
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return 0
}

// Driver is the binary kamakura runs and where it came from, for kamakura status.
type Driver struct{ Path, Version, Source string }

func selectDriver() (Driver, error) {
	best := Driver{}
	seen := map[string]bool{}
	for _, c := range installedDriverCandidates() {
		p, e := filepath.EvalSymlinks(c)
		if e != nil || seen[p] {
			continue
		}
		seen[p] = true
		if info, e := os.Stat(p); e != nil || info.IsDir() || info.Mode()&0o111 == 0 || !trustedDriver(p) {
			continue
		}
		v, e := driverVersionOf(p)
		if e != nil || compareVersions(v, driverVersion) < 0 || (best.Path != "" && compareVersions(v, best.Version) <= 0) {
			continue
		}
		best = Driver{Path: p, Version: v, Source: "installed"}
	}
	if best.Path != "" {
		return best, nil
	}
	p, e := path(filepath.Join("driver", "cua-driver"+exeSuffix()))
	if e != nil {
		return Driver{}, e
	}
	if _, e = os.Stat(p); e != nil {
		return Driver{}, errors.New("install verified driver with kamakura install-driver first, or install Cua Driver")
	}
	return Driver{Path: p, Version: driverVersion, Source: "bundled"}, nil
}

// driverArgs: on macOS the installed app's plain "mcp" proxies to CuaDriver.app, so Screen
// Recording and Accessibility stay with Cua's signed app identity. With --direct the MCP process
// owns them and macOS attributes them to kamakura, whose home-built signature changes on every
// rebuild, so the owner is asked again each time. The bundled copy is not an app: it stays direct.
func driverArgs(d Driver) []string {
	if d.Source == "installed" && runtime.GOOS == "darwin" {
		return []string{"mcp"}
	}
	return []string{"mcp", "--direct"}
}
