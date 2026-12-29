//go:build !dev

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// show öffnet den Standardbrowser.
func show(address string) error { return exec.Command("/usr/bin/open", address).Run() }

// detach startet das Programm noch einmal losgelöst und beendet den ersten Lauf. Sonst hielte macOS die App für geöffnet und
// ein zweiter Doppelklick brächte kein Fenster.
func detach() bool {
	const mark = "BASTION_UPLOAD_DETACHED"
	if os.Getenv(mark) != "" {
		return false
	}
	self, err := os.Executable()
	if err != nil {
		return false
	}
	again := exec.Command(self, os.Args[1:]...)
	again.Env = append(os.Environ(), mark+"=1")
	again.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return again.Start() == nil
}
