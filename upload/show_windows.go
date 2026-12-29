//go:build !dev

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

// show öffnet Edge als eigenes Fenster ohne Adressleiste, sonst den Standardbrowser.
func show(address string) error {
	for _, base := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles")} {
		edge := filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe")
		if _, err := os.Stat(edge); base != "" && err == nil && exec.Command(edge, "--app="+address, "--window-size=1240,900").Start() == nil {
			return nil
		}
	}
	open, _ := syscall.UTF16PtrFromString("open")
	target, _ := syscall.UTF16PtrFromString(address)
	const normal = 1
	if code, _, err := shellExecute.Call(0, uintptr(unsafe.Pointer(open)), uintptr(unsafe.Pointer(target)), 0, 0, normal); code <= 32 {
		return err
	}
	return nil
}

func detach() bool { return false }
