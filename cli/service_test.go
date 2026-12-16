package main

import (
	"strings"
	"testing"
)

func TestSystemdUnitEscaping(t *testing.T) {
	unit := systemdUnit("/home/a b/%h/\"cli\\file", "/bin\r\nInjected=yes%u")
	for _, line := range []string{`ExecStart=":/home/a b/%%h/\"cli\\file" start`, `ExecStop=":/home/a b/%%h/\"cli\\file" stop`, `Environment="PATH=/bin\r\nInjected=yes%%u"`} {
		if !strings.Contains(unit, line+"\n") {
			t.Fatalf("missing %q in %s", line, unit)
		}
	}
}
