//go:build !windows && !darwin && !dev

package main

import "os/exec"

func show(address string) error { return exec.Command("xdg-open", address).Start() }

func detach() bool { return false }
