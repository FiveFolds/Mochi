package main

import (
	"bufio"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

const autoResumeWarning = "Note: with auto-resume on, the assistant can run commands on this computer as soon as kamakura starts, including after a reboot while you are away. Dangerous actions still need your approval in the DM, and kamakura pause or kamakura stop takes over at any time."

// startHook lets tests start the connector without a login service (set in init to avoid an initialization cycle).
var startHook func() error

func init() { startHook = func() error { return command([]string{"start"}) } }

// pairClient never follows redirects, like kamakura auth; tests swap in their TLS test client.
var pairClient = func() *http.Client {
	return &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// startsPaused: terminal mode always begins paused; a background start follows the auto-resume choice.
func startsPaused(c Config, foreground bool) bool { return foreground || !c.AutoResume }

// setup pairs this computer and starts the connector now and at every login, in one command:
//
//	kamakura setup [CODE] [--server ORIGIN] [--auto-resume] [--no-service]
//
// A server given before is reused, so re-pairing only needs the new code.
func setup(args []string) error {
	args, server, explicit, e := serverChoice(args)
	if e != nil {
		return e
	}
	var code string
	autoResume, service := false, true
	for _, arg := range args {
		switch {
		case arg == "--auto-resume":
			autoResume = true
		case arg == "--no-service":
			service = false
		case strings.HasPrefix(arg, "--"):
			return fmt.Errorf("unknown setup option %s", arg)
		case code == "":
			code = strings.TrimSpace(arg)
		default:
			return errors.New("usage: kamakura setup [CODE] [--server ORIGIN] [--auto-resume] [--no-service]")
		}
	}
	var previous Config
	hadConfig := readJSON("config.json", &previous) == nil
	if !explicit && hadConfig && previous.CoreURL != "" {
		server = previous.CoreURL
	}
	if code == "" {
		fmt.Print("Pairing code from /pair in your owner DM: ")
		scanner := bufio.NewScanner(os.Stdin)
		if !scanner.Scan() || strings.TrimSpace(scanner.Text()) == "" {
			return errors.New("missing code: send /pair in your owner DM, then run kamakura setup CODE")
		}
		code = strings.TrimSpace(scanner.Text())
	}
	if e := stopRunning(); e != nil {
		return e
	}
	name, _ := os.Hostname()
	c, e := pair(pairClient(), server, code, name)
	if e != nil {
		return e
	}
	// Re-pairing keeps an earlier auto-resume choice unless it is turned on now.
	c.AutoResume = autoResume || (hadConfig && previous.AutoResume)
	if e := writeJSON("config.json", c); e != nil {
		return e
	}
	fmt.Printf("Paired with %s as device %s.\n", server, short(c.DeviceID))
	if c.AutoResume {
		fmt.Println(autoResumeWarning)
	}
	how := "started now (no login item)"
	if service {
		exe, e := os.Executable()
		if e != nil {
			return e
		}
		described, e := installService(exe)
		switch {
		case errors.Is(e, errNoService):
			fmt.Println(e)
			if e := startHook(); e != nil {
				return e
			}
		case e != nil:
			return fmt.Errorf("paired, but setting up login startup failed: %w (run kamakura start yourself)", e)
		default:
			how = "starts at every login via " + described
		}
	} else if e := startHook(); e != nil {
		return e
	}
	var s State
	for i := 0; i < 50; i++ {
		if readJSON("state.json", &s) == nil && fresh(s) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !fresh(s) {
		return errors.New("paired, but the connector did not start; try kamakura start --foreground to see why")
	}
	fmt.Println("kamakura is running and " + how + ".")
	if c.AutoResume {
		fmt.Println("It is resumed: the assistant can work on this computer now.")
	} else {
		fmt.Println("It is paused. Run kamakura resume when you want the assistant to work here, or kamakura auto-resume on to skip this step.")
	}
	return nil
}

// stopRunning stops a connector that is already running, since pairing replaces its token.
func stopRunning() error {
	var s State
	if readJSON("state.json", &s) != nil || !fresh(s) {
		return nil
	}
	if e := writeJSON("control.json", Control{RunID: s.RunID, Paused: true, Stop: true}); e != nil {
		return e
	}
	for i := 0; i < 50; i++ {
		time.Sleep(100 * time.Millisecond)
		if readJSON("state.json", &s) != nil || !fresh(s) {
			return nil
		}
	}
	return errors.New("the running connector did not stop; run kamakura stop and try again")
}

func short(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}
