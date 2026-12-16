package main

import (
	"context"
	"golang.org/x/sys/windows"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setBroadDACL(t *testing.T, p string) {
	t.Helper()
	sd, e := windows.SecurityDescriptorFromString("D:P(A;;FA;;;WD)")
	if e != nil {
		t.Fatal(e)
	}
	dacl, _, e := sd.DACL()
	if e != nil {
		t.Fatal(e)
	}
	if e = windows.SetNamedSecurityInfo(p, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); e != nil {
		t.Fatal(e)
	}
}
func TestWindowsPrivateDACL(t *testing.T) {
	p := t.TempDir()
	setBroadDACL(t, p)
	if e := secureDir(p); e != nil {
		t.Fatal(e)
	}
	fpath := filepath.Join(p, "existing.json")
	if e := os.WriteFile(fpath, []byte(`{"token":"synthetic"}`), 0600); e != nil {
		t.Fatal(e)
	}
	setBroadDACL(t, fpath)
	f, e := os.Open(fpath)
	if e != nil {
		t.Fatal(e)
	}
	if e = checkPrivateFile(f); e == nil {
		t.Fatal("accepted broad existing token file")
	}
	f.Close()
	if e = secureNewFile(fpath); e != nil {
		t.Fatal(e)
	}
	f, e = os.Open(fpath)
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if e = checkPrivateFile(f); e != nil {
		t.Fatal(e)
	}
}

func TestWindowsShellQuotedCommand(t *testing.T) {
	out, err := shell(context.Background(), `set "value=two words" && echo "hello world"`).CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != `"hello world"` {
		t.Fatalf("shell output %q, error %v", out, err)
	}
}

func TestWindowsExecutablePermissions(t *testing.T) {
	p := filepath.Join(t.TempDir(), "cli.exe")
	if err := os.WriteFile(p, nil, 0600); err != nil {
		t.Fatal(err)
	}
	setBroadDACL(t, p)
	if verifyExecutablePermissions(p, nil) == nil {
		t.Fatal("accepted writable executable")
	}
	if err := secureNewFile(p); err != nil {
		t.Fatal(err)
	}
	if err := verifyExecutablePermissions(p, nil); err != nil {
		t.Fatal(err)
	}
}

func TestUntrustedWindowsOwner(t *testing.T) {
	sd, err := windows.SecurityDescriptorFromString("O:WD")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := checkOwner(sd); err == nil {
		t.Fatal("accepted untrusted owner SID")
	}
}
