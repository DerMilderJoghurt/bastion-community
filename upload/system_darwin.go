package main

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

const keychain = "rmm.bastion.community-upload"

// loadSecret liest aus dem Schlüsselbund.
func loadSecret() ([]byte, error) {
	out, err := exec.Command("/usr/bin/security", "find-generic-password", "-s", keychain, "-a", "github", "-w").Output()
	if err != nil {
		return nil, err
	}
	return hex.DecodeString(string(bytes.TrimSpace(out)))
}

// saveSecret übergibt den Wert über die Eingabe, in der Befehlszeile könnte ihn jedes andere Programm sehen.
func saveSecret(data []byte) error {
	command := exec.Command("/usr/bin/security", "-i")
	command.Stdin = strings.NewReader(fmt.Sprintf("add-generic-password -U -s %s -a github -l \"%s\" -w %s\n", keychain, appName, hex.EncodeToString(data)))
	if out, err := command.CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %s", err, bytes.TrimSpace(out))
	}
	if kept, err := loadSecret(); err != nil || !bytes.Equal(kept, data) {
		return errors.New("der Schlüsselbund hat die Anmeldung nicht behalten")
	}
	return nil
}

func deleteSecret() error {
	_ = exec.Command("/usr/bin/security", "delete-generic-password", "-s", keychain, "-a", "github").Run()
	return nil
}

func tell(text string) {
	_ = exec.Command("/usr/bin/osascript", "-e", "on run argv", "-e", "display alert (item 1 of argv) message (item 2 of argv) as critical", "-e", "end run", appName, text).Run()
}
