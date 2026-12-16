package main

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// Login startup for `kamakura setup`: a per-user LaunchAgent on macOS or a systemd user unit on
// Linux that runs `kamakura start` at login. Nothing system-wide is installed and no elevation
// is requested; Windows users start the connector themselves.

const defaultAgentLabel = "com.kamakura.cli"

var errNoService = errors.New("login startup is not set up automatically on this OS; run kamakura start after login")

func xmlText(value string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(value))
	return b.String()
}

// existingAgent finds a LaunchAgent that already runs this binary's start command, so setup
// updates it instead of adding a second agent that races it at login.
func existingAgent(dir, exe string) (path, label string) {
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".plist") {
			continue
		}
		p := filepath.Join(dir, entry.Name())
		data, e := os.ReadFile(p)
		if e != nil || !bytes.Contains(data, []byte("<string>"+xmlText(exe)+"</string>")) || !bytes.Contains(data, []byte("<string>start</string>")) {
			continue
		}
		return p, strings.TrimSuffix(entry.Name(), ".plist")
	}
	return filepath.Join(dir, defaultAgentLabel+".plist"), defaultAgentLabel
}

func launchAgentPlist(label, exe, logPath, path string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>` + xmlText(label) + `</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + xmlText(exe) + `</string>
		<string>start</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>AbandonProcessGroup</key>
	<true/>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>` + xmlText(path) + `</string>
		<key>LANG</key>
		<string>en_US.UTF-8</string>
	</dict>
	<key>StandardOutPath</key>
	<string>` + xmlText(logPath) + `</string>
	<key>StandardErrorPath</key>
	<string>` + xmlText(logPath) + `</string>
</dict>
</plist>
`
}

func systemdUnit(exe string, path string) string {
	// Quote each directive value as one word. C escapes keep CR/LF inside the
	// word and %% preserves a literal percent during specifier expansion.
	quote := func(s string) string {
		return "\"" + strings.NewReplacer("\\", "\\\\", "\"", "\\\"", "\r", "\\r", "\n", "\\n", "%", "%%").Replace(s) + "\""
	}
	// kamakura start detaches its connector and exits, so the unit is a oneshot that stays "active".
	return "[Unit]\nDescription=kamakura local connector\nAfter=network-online.target\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nEnvironment=" + quote("PATH="+path) + "\nExecStart=" + quote(":"+exe) + " start\nExecStop=" + quote(":"+exe) + " stop\n\n[Install]\nWantedBy=default.target\n"
}

// installService writes the login item and starts it now. It returns a short description.
func installService(exe string) (string, error) {
	home, e := os.UserHomeDir()
	if e != nil {
		return "", e
	}
	path := os.Getenv("PATH")
	switch runtime.GOOS {
	case "darwin":
		dir := filepath.Join(home, "Library", "LaunchAgents")
		if e := os.MkdirAll(dir, 0o755); e != nil {
			return "", e
		}
		plist, label := existingAgent(dir, exe)
		logPath := filepath.Join(home, "Library", "Logs", "kamakura.log")
		if e := os.WriteFile(plist, []byte(launchAgentPlist(label, exe, logPath, path)), 0o644); e != nil {
			return "", e
		}
		domain := fmt.Sprintf("gui/%d", os.Getuid())
		_ = exec.Command("launchctl", "bootout", domain+"/"+label).Run()
		if out, e := exec.Command("launchctl", "bootstrap", domain, plist).CombinedOutput(); e != nil {
			return "", fmt.Errorf("launchctl bootstrap failed: %s", strings.TrimSpace(string(out)))
		}
		return "login agent " + label + " (" + plist + ")", nil
	case "linux":
		dir := filepath.Join(home, ".config", "systemd", "user")
		if e := os.MkdirAll(dir, 0o755); e != nil {
			return "", e
		}
		unit := filepath.Join(dir, "kamakura.service")
		if e := os.WriteFile(unit, []byte(systemdUnit(exe, path)), 0o644); e != nil {
			return "", e
		}
		for _, args := range [][]string{{"--user", "daemon-reload"}, {"--user", "enable", "--now", "kamakura.service"}} {
			if out, e := exec.Command("systemctl", args...).CombinedOutput(); e != nil {
				return "", fmt.Errorf("systemctl %s failed: %s", strings.Join(args, " "), strings.TrimSpace(string(out)))
			}
		}
		return "systemd user unit " + unit, nil
	}
	return "", errNoService
}
