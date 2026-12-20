//go:build !windows

package main

import (
	"context"
	"os"
	"os/exec"
	"syscall"
)

func secureNewFile(p string) error { return os.Chmod(p, 0600) }
func checkPrivateFile(f *os.File) error {
	s, e := f.Stat()
	if e != nil {
		return e
	}
	if !s.Mode().IsRegular() || s.Mode().Perm()&0077 != 0 {
		return os.ErrPermission
	}
	return nil
}
func verifyExecutablePermissions(_ string, st os.FileInfo) error {
	stat, ok := st.Sys().(*syscall.Stat_t)
	if !ok || (stat.Uid != 0 && stat.Uid != uint32(os.Getuid())) || st.Mode().Perm()&0022 != 0 {
		return os.ErrPermission
	}
	return nil
}

func secureDir(p string) error {
	st, err := os.Lstat(p)
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return os.ErrPermission
	}
	fd, err := syscall.Open(p, syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_RDONLY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), p)
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uint32(os.Getuid()) || !os.SameFile(st, info) {
		return os.ErrPermission
	}
	return f.Chmod(0700)
}
func replaceFile(a, b string) error { return os.Rename(a, b) }
func detach(c *exec.Cmd)            { c.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
func shell(ctx context.Context, command string) *exec.Cmd {
	c := exec.CommandContext(ctx, "/bin/sh", "-c", command)
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error {
		if c.Process == nil {
			return nil
		}
		return syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	}
	return c
}
