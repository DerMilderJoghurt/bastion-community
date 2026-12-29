package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

var (
	crypt32       = syscall.NewLazyDLL("crypt32.dll")
	protectData   = crypt32.NewProc("CryptProtectData")
	unprotectData = crypt32.NewProc("CryptUnprotectData")
	localFree     = syscall.NewLazyDLL("kernel32.dll").NewProc("LocalFree")
	messageBox    = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	shellExecute  = syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
)

type blob struct {
	size uint32
	data *byte
}

// crypt ver- und entschlüsselt mit dem Schlüssel des angemeldeten Windows-Benutzers.
func crypt(proc *syscall.LazyProc, data []byte) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("leer")
	}
	in, out := blob{uint32(len(data)), &data[0]}, blob{}
	const noDialog = 1
	if ok, _, err := proc.Call(uintptr(unsafe.Pointer(&in)), 0, 0, 0, 0, noDialog, uintptr(unsafe.Pointer(&out))); ok == 0 {
		return nil, err
	}
	defer func() { _, _, _ = localFree.Call(uintptr(unsafe.Pointer(out.data))) }()
	return append([]byte(nil), unsafe.Slice(out.data, out.size)...), nil
}

func secretPath() string {
	base, _ := os.UserConfigDir()
	return filepath.Join(base, appName, "login")
}

func loadSecret() ([]byte, error) {
	data, err := os.ReadFile(secretPath())
	if err != nil {
		return nil, err
	}
	return crypt(unprotectData, data)
}

func saveSecret(data []byte) error {
	sealed, err := crypt(protectData, data)
	if err != nil {
		return err
	}
	return os.WriteFile(secretPath(), sealed, 0o600)
}

func deleteSecret() error {
	if err := os.Remove(secretPath()); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// tell zeigt eine Meldung, ein Fenster gibt es an dieser Stelle noch nicht.
func tell(text string) {
	t, _ := syscall.UTF16PtrFromString(text)
	title, _ := syscall.UTF16PtrFromString(appName)
	_, _, _ = messageBox.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(title)), 0x10)
}

func keepAwake(bool) {}
