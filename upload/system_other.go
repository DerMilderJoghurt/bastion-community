//go:build !windows && !darwin

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Nur zum Entwickeln und Testen. Ausgeliefert wird das Programm für Windows und macOS.

func secretPath() string {
	base, _ := os.UserConfigDir()
	return filepath.Join(base, appName, "login")
}

func loadSecret() ([]byte, error)  { return os.ReadFile(secretPath()) }
func saveSecret(data []byte) error { return os.WriteFile(secretPath(), data, 0o600) }
func deleteSecret() error {
	if err := os.Remove(secretPath()); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
func tell(text string) { fmt.Fprintln(os.Stderr, text) }

func keepAwake(bool) {}
