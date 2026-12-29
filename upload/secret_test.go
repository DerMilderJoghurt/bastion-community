package main

import (
	"bytes"
	"testing"
)

// Läuft auf jedem System mit dessen eigenem Speicher.
func TestSecret(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	base := t.TempDir()
	t.Setenv("AppData", base)
	if _, err := configDir(); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][]byte{[]byte(`{"Token":"a \"b\" ä"}`), bytes.Repeat([]byte("x"), 1200)} {
		if err := saveSecret(want); err != nil {
			t.Fatal(err)
		}
		if got, err := loadSecret(); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("%q %v", got, err)
		}
	}
	if err := deleteSecret(); err != nil {
		t.Fatal(err)
	}
	if got, err := loadSecret(); err == nil {
		t.Fatalf("noch da: %q", got)
	}
}
