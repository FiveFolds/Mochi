package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeStart stands in for kamakura start: it records the start control and reports a fresh running state.
func fakeStart(t *testing.T, paused *bool) func() error {
	return func() error {
		var c Config
		if e := readJSON("config.json", &c); e != nil {
			t.Fatal(e)
		}
		*paused = startsPaused(c, false)
		return writeJSON("state.json", State{RunID: "test", PID: os.Getpid(), Connected: true, Paused: *paused, Updated: time.Now().UnixMilli()})
	}
}

func TestSetupPairsRemembersServerAndAutoResume(t *testing.T) {
	isolated(t)
	pairs := 0
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/local-devices/pair" {
			http.NotFound(w, r)
			return
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["code"] == "" {
			t.Fatal("missing code")
		}
		pairs++
		_ = json.NewEncoder(w).Encode(map[string]string{"deviceId": "dev-" + body["code"], "token": "tok", "ownerId": "owner"})
	}))
	defer srv.Close()
	priorClient, priorStart := pairClient, startHook
	defer func() { pairClient, startHook = priorClient, priorStart }()
	pairClient = srv.Client
	var paused bool
	startHook = fakeStart(t, &paused)

	if e := setup([]string{"first-code", "--server", srv.URL, "--auto-resume", "--no-service"}); e != nil {
		t.Fatal(e)
	}
	var c Config
	if e := readJSON("config.json", &c); e != nil || c.CoreURL != srv.URL || !c.AutoResume || c.DeviceID != "dev-first-code" {
		t.Fatalf("first setup config %+v %v", c, e)
	}
	if paused {
		t.Fatal("auto-resume should start resumed")
	}
	// Re-pairing needs only the new code: the server and the auto-resume choice carry over.
	_ = writeJSON("state.json", State{})
	if e := setup([]string{"second-code", "--no-service"}); e != nil {
		t.Fatal(e)
	}
	if e := readJSON("config.json", &c); e != nil || c.CoreURL != srv.URL || !c.AutoResume || c.DeviceID != "dev-second-code" || pairs != 2 {
		t.Fatalf("second setup config %+v pairs=%d %v", c, pairs, e)
	}
}

func TestSetupRejectsUnknownOptions(t *testing.T) {
	isolated(t)
	if e := setup([]string{"code", "--resume-forever"}); e == nil || !strings.Contains(e.Error(), "unknown setup option") {
		t.Fatalf("got %v", e)
	}
}

func TestStartsPausedUnlessAutoResume(t *testing.T) {
	if !startsPaused(Config{}, false) || startsPaused(Config{AutoResume: true}, false) {
		t.Fatal("background start must follow auto-resume")
	}
	if !startsPaused(Config{AutoResume: true}, true) {
		t.Fatal("terminal mode always starts paused")
	}
}

func TestAutoResumeCommand(t *testing.T) {
	isolated(t)
	if e := command([]string{"auto-resume", "on"}); e == nil {
		t.Fatal("unpaired device must be refused")
	}
	if e := writeJSON("config.json", Config{CoreURL: "https://core.example", DeviceID: "d", Token: "t", OwnerID: "o"}); e != nil {
		t.Fatal(e)
	}
	for _, want := range []bool{true, false} {
		arg := map[bool]string{true: "on", false: "off"}[want]
		if e := command([]string{"auto-resume", arg}); e != nil {
			t.Fatal(e)
		}
		var c Config
		if e := readJSON("config.json", &c); e != nil || c.AutoResume != want || c.Token != "t" {
			t.Fatalf("auto-resume %s: %+v %v", arg, c, e)
		}
	}
	if e := command([]string{"auto-resume", "maybe"}); e == nil {
		t.Fatal("invalid value accepted")
	}
}

func TestExistingLaunchAgentIsReused(t *testing.T) {
	dir := t.TempDir()
	exe := "/Users/someone/go/bin/kamakura"
	if p, label := existingAgent(dir, exe); label != defaultAgentLabel || filepath.Base(p) != defaultAgentLabel+".plist" {
		t.Fatalf("no agent yet: %s %s", p, label)
	}
	mine := filepath.Join(dir, "dev.someone.kamakura.plist")
	if e := os.WriteFile(mine, []byte(launchAgentPlist("dev.someone.kamakura", exe, "/tmp/kamakura.log", "/usr/bin")), 0o644); e != nil {
		t.Fatal(e)
	}
	_ = os.WriteFile(filepath.Join(dir, "other.plist"), []byte("<string>/bin/other</string><string>start</string>"), 0o644)
	if p, label := existingAgent(dir, exe); p != mine || label != "dev.someone.kamakura" {
		t.Fatalf("existing agent not reused: %s %s", p, label)
	}
}

func TestLaunchAgentPlistEscapesValues(t *testing.T) {
	plist := launchAgentPlist("com.kamakura.cli", "/Users/a&b/kamakura", "/tmp/k.log", "/usr/bin:/x<y>")
	for _, want := range []string{"<string>/Users/a&amp;b/kamakura</string>", "<string>start</string>", "<string>/usr/bin:/x&lt;y&gt;</string>", "<key>RunAtLoad</key>"} {
		if !strings.Contains(plist, want) {
			t.Fatalf("plist missing %q:\n%s", want, plist)
		}
	}
	if unit := systemdUnit("/home/a/kamakura", "/usr/bin:/a b"); !strings.Contains(unit, "Environment=\"PATH=/usr/bin:/a b\"") || !strings.Contains(unit, `ExecStart=":/home/a/kamakura" start`) {
		t.Fatalf("unit:\n%s", unit)
	}
}
