//go:build dev

package main

import (
	"fmt"
	"os"
	"strings"
)

// Nur für Tests: ein nachgebautes GitHub statt des echten.
const dev = true

var apiURL, webURL = os.Getenv("FAKE_GITHUB"), os.Getenv("FAKE_GITHUB")

func rawAddress(u string) string {
	return strings.Replace(u, "https://raw.githubusercontent.com", os.Getenv("FAKE_GITHUB")+"/raw", 1)
}

// window zeigt im Testbau das echte Fenster, falls verlangt.
var window func(address string) error

func show(address string) error {
	fmt.Println(address)
	if window != nil {
		return window(address)
	}
	return nil
}
