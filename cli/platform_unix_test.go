//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSecureDirRejectsSymlink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if secureDir(link) == nil {
		t.Fatal("accepted symlink")
	}
	if err := secureDir(target); err != nil {
		t.Fatal(err)
	}
}
