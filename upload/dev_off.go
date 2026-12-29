//go:build !dev

package main

const (
	dev    = false
	apiURL = "https://api.github.com"
	webURL = "https://github.com"
)

func rawAddress(u string) string { return u }
