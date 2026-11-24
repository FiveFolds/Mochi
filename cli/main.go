package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func fmtPID(p int) string { return strconv.Itoa(p) }
func randomID() string {
	b := make([]byte, 32)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b)
}
func main() {
	if e := command(os.Args[1:]); e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}

// Server selection applies at pairing time. Existing tokens stay bound to the
// stored origin, so changing an environment variable cannot redirect credentials.
func serverArgs(args []string) ([]string, string, error) {
	remaining, core, _, e := serverChoice(args)
	return remaining, core, e
}

// serverChoice also reports whether the origin came from --server or KAMAKURA_SERVER rather than the default.
func serverChoice(args []string) ([]string, string, bool, error) {
	core := strings.TrimSpace(os.Getenv("KAMAKURA_SERVER"))
	remaining := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--server" {
			i++
			if i == len(args) || strings.TrimSpace(args[i]) == "" || strings.HasPrefix(args[i], "--") {
				return nil, "", false, errors.New("--server requires an HTTPS or WSS origin")
			}
			core = args[i]
		} else if strings.HasPrefix(arg, "--server=") {
			core = strings.TrimPrefix(arg, "--server=")
			if strings.TrimSpace(core) == "" {
				return nil, "", false, errors.New("--server requires an HTTPS or WSS origin")
			}
		} else {
			remaining = append(remaining, arg)
		}
	}
	explicit := core != ""
	if core == "" {
		core = "https://kamakura.example.com"
	}
	if _, e := coreEndpoint(core, "/", false); e != nil {
		return nil, "", false, e
	}
	return remaining, core, explicit, nil
}

const usageText = `kamakura connects this computer to your assistant so it can run commands here.

Getting started (one time):
  1. Send /pair in your owner DM and copy the code it gives you.
  2. kamakura setup CODE [--server https://your-server] [--auto-resume]
     Pairs, remembers the server, and starts kamakura now and at every login.

Everyday:
  kamakura status              Is it connected, and is it paused?
  kamakura resume              Let the assistant run commands here.
  kamakura pause               Stop new work and cancel what is running.
  kamakura auto-resume on|off  Start resumed after login and restarts (off: always start paused).

More:
  kamakura start [--foreground] | stop | auth | install-driver | update [TAG] | version
`

func command(args []string) error {
	if len(args) > 0 && args[0] == "setup" {
		return setup(args[1:])
	}
	if len(args) > 0 && args[0] == "update" {
		return cliUpdate(args[1:])
	}
	if len(args) == 1 && args[0] == "version" {
		fmt.Println("kamakura-cli", buildRevision)
		return nil
	}
	var core string
	var e error
	args, core, e = serverArgs(args)
	if e != nil {
		return e
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(usageText)
		return nil
	}
	switch args[0] {
	case "auth":
		var s State
		_ = readJSON("state.json", &s)
		if fresh(s) {
			return errors.New("stop connector before pairing")
		}
		name, _ := os.Hostname()
		fmt.Print("Owner DM pairing code (not stored) ")
		scanner := bufio.NewScanner(os.Stdin)
		if !scanner.Scan() {
			return errors.New("missing code")
		}
		code := strings.TrimSpace(scanner.Text())
		if code == "" {
			return errors.New("missing code")
		}
		client := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		c, e := pair(client, core, code, name)
		if e != nil {
			return e
		}
		if e = writeJSON("config.json", c); e == nil {
			fmt.Println("Device paired. Run kamakura start, then kamakura resume when ready.")
		}
		return e
	case "install-driver":
		p, e := installDriver()
		if e == nil {
			fmt.Println("Verified driver installed at", p)
		}
		return e
	case "start":
		var c Config
		if e := readJSON("config.json", &c); e != nil {
			return errors.New("run kamakura auth first")
		}
		var s State
		_ = readJSON("state.json", &s)
		if fresh(s) {
			return errors.New("connector already running")
		}
		runID := randomID()
		foreground := len(args) > 1 && args[1] == "--foreground"
		startPaused := startsPaused(c, foreground)
		if e := writeJSON("control.json", Control{RunID: runID, Paused: startPaused}); e != nil {
			return e
		}
		if len(args) > 1 && args[1] == "--foreground" {
			go terminalControl(runID)
			return run(c, runID)
		}
		if len(args) > 1 {
			return errors.New("unknown start option")
		}
		exe, e := os.Executable()
		if e != nil {
			return e
		}
		child := exec.Command(exe, "_run", runID)
		detach(child)
		child.Stdin = nil
		child.Stdout = nil
		child.Stderr = nil
		if e = child.Start(); e != nil {
			return e
		}
		_ = child.Process.Release()
		for i := 0; i < 50; i++ {
			time.Sleep(100 * time.Millisecond)
			_ = readJSON("state.json", &s)
			if s.RunID == runID && fresh(s) {
				if startPaused {
					fmt.Println("Connector started paused. Use kamakura resume to allow approved core requests, kamakura pause to take over.")
				} else {
					fmt.Println("Connector started resumed (auto-resume is on). Use kamakura pause to take over.")
				}
				return nil
			}
		}
		return errors.New("connector did not start; try kamakura start --foreground")
	case "_run":
		if len(args) != 2 {
			return errors.New("invalid connector invocation")
		}
		var c Config
		if e := readJSON("config.json", &c); e != nil {
			return e
		}
		return run(c, args[1])
	case "pause", "resume", "stop":
		var s State
		if e := readJSON("state.json", &s); e != nil || !fresh(s) {
			return errors.New("connector is not running")
		}
		ctl := Control{RunID: s.RunID, Paused: args[0] != "resume", Stop: args[0] == "stop"}
		if e := writeJSON("control.json", ctl); e != nil {
			return e
		}
		if ctl.Stop {
			for i := 0; i < 50; i++ {
				time.Sleep(100 * time.Millisecond)
				_ = readJSON("state.json", &s)
				if !fresh(s) {
					fmt.Println("Connector stopped.")
					return nil
				}
			}
			return errors.New("stop requested; connector still draining")
		}
		fmt.Println("Local control set to", args[0])
		return nil
	case "status":
		var s State
		_ = readJSON("state.json", &s)
		if !fresh(s) {
			fmt.Println("Stopped")
			return nil
		}
		var c Config
		_ = readJSON("config.json", &c)
		fmt.Printf("Running, connected=%t, paused=%t, auto-resume=%t\n", s.Connected, s.Paused, c.AutoResume)
		if d, e := selectDriver(); e == nil {
			fmt.Printf("Driver: %s %s (%s)\n", d.Source, d.Version, d.Path)
		}
		if s.Paused {
			fmt.Println("Paused: the assistant cannot run commands here. Run kamakura resume when you want it to.")
		}
		return nil
	case "auto-resume":
		if len(args) != 2 || (args[1] != "on" && args[1] != "off") {
			return errors.New("usage: kamakura auto-resume on|off")
		}
		var c Config
		if e := readJSON("config.json", &c); e != nil {
			return errors.New("not paired yet: run kamakura setup CODE")
		}
		c.AutoResume = args[1] == "on"
		if e := writeJSON("config.json", c); e != nil {
			return e
		}
		if c.AutoResume {
			fmt.Println(autoResumeWarning)
			fmt.Println("Auto-resume on: from the next start or login, kamakura starts resumed. Run kamakura resume to resume now.")
		} else {
			fmt.Println("Auto-resume off: kamakura starts paused; run kamakura resume each time you want it to work.")
		}
		return nil
	}
	return errors.New("unknown kamakura command")
}
func terminalControl(runID string) {
	fmt.Println("Starts paused. Type resume, pause, or stop. Closing stdin pauses.")
	s := bufio.NewScanner(os.Stdin)
	for s.Scan() {
		v := strings.TrimSpace(s.Text())
		if v == "pause" || v == "resume" || v == "stop" {
			_ = writeJSON("control.json", Control{RunID: runID, Paused: v != "resume", Stop: v == "stop"})
		}
	}
	_ = writeJSON("control.json", Control{RunID: runID, Paused: true})
}
