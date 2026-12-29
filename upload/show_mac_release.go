//go:build darwin && !dev

package main

func show(address string) error { return openWindow(address) }
