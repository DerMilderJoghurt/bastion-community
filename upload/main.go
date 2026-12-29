// Bastion Community Upload: lädt Skripte aus einem GitHub-Repository, von einem Link oder aus Dateien in die Community von Bastion RMM.
//
// Das Programm öffnet einen Dienst nur auf diesem PC. Die Oberfläche zeigt am Mac ein eigenes Fenster, unter Windows ein Fenster von Edge. Sind alle Fenster zu, beendet es sich.
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed VERSION
var versionFile string

//go:embed web
var webFiles embed.FS

const (
	appName  = "Bastion Community Upload"
	firstUse = 2 * time.Minute  // so lange darf der Browser zum Öffnen brauchen
	afterUse = 15 * time.Second // so lange läuft es nach dem letzten Fenster weiter, etwa beim Neuladen
)

var kinds = map[string]string{".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png"}

var (
	sending atomic.Bool // gerade läuft ein Upload
	atEnd   = func() {} // räumt auf, am Mac beendet macOS das Programm an run vorbei
)

type server struct {
	key, host string
	dir       string
	github    *github
	settings  sync.Mutex
	windows   atomic.Int32
	left      chan struct{}
}

func main() {
	if err := run(); err != nil {
		log.Print(err)
		tell("Das Programm konnte nicht starten: " + err.Error())
		os.Exit(1)
	}
}

func configDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, appName)
	return dir, os.MkdirAll(dir, 0o700)
}

func run() error {
	dir, err := configDir()
	if err != nil {
		return err
	}
	running := filepath.Join(dir, "running")
	if address, err := os.ReadFile(running); err == nil && alive(string(address)) {
		return show(string(address)) // läuft schon, dort weitermachen
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	random := make([]byte, 24)
	_, _ = rand.Read(random)
	s := &server{key: hex.EncodeToString(random), host: listener.Addr().String(), dir: dir, github: newGitHub(), left: make(chan struct{}, 1)}
	address := "http://" + s.host + "/#" + s.key
	if err := os.WriteFile(running, []byte(address), 0o600); err != nil {
		return err
	}
	atEnd = func() { _ = os.Remove(running) }
	defer atEnd()
	web := &http.Server{Handler: s.handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = web.Serve(listener) }()
	if err := show(address); err != nil {
		return err
	}
	s.waitForEnd()
	ctx, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	_ = web.Shutdown(ctx)
	return nil
}

// alive prüft, ob unter der Adresse noch ein anderes Fenster dieses Programms antwortet.
func alive(address string) bool {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Fragment == "" {
		return false
	}
	request, _ := http.NewRequest(http.MethodGet, "http://"+u.Host+"/api/state", nil)
	request.Header.Set("X-Key", u.Fragment)
	response, err := (&http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{}}).Do(request)
	if err != nil {
		return false
	}
	_ = response.Body.Close()
	return response.StatusCode == http.StatusOK
}

func (s *server) waitForEnd() {
	wait := firstUse
	for {
		select {
		case <-s.left:
			wait = afterUse
		case <-time.After(wait):
			if s.windows.Load() == 0 {
				return
			}
			wait = afterUse
		}
	}
}

func (s *server) handler() http.Handler {
	files, _ := fs.Sub(webFiles, "web")
	static := http.FileServerFS(files)
	api := http.NewServeMux()
	api.HandleFunc("GET /api/state", s.state)
	api.HandleFunc("PUT /api/settings", s.saveSettings)
	api.HandleFunc("PUT /api/sending", setSending)
	api.HandleFunc("GET /api/alive", s.alive)
	api.HandleFunc("GET /api/wait", wait)
	api.HandleFunc("GET /api/fetch", fetch)
	api.HandleFunc("POST /api/login", s.login)
	api.HandleFunc("POST /api/login/poll", s.loginPoll)
	api.HandleFunc("POST /api/login/token", s.loginToken)
	api.HandleFunc("POST /api/logout", s.logout)
	api.HandleFunc("DELETE /api/issue/{owner}/{repo}/{number}", s.github.deleteIssue)
	api.HandleFunc("/api/gh/", s.github.proxy)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		// Nur unter der eigenen Adresse antworten, sonst käme eine fremde Seite über einen umgebogenen Namen herein.
		if r.Host != s.host {
			http.Error(w, "Falsche Adresse", http.StatusForbidden)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			// Windows liest die Art einer Datei aus der Registrierung, dort steht für .js oft das Falsche.
			if kind := kinds[path.Ext(r.URL.Path)]; kind != "" {
				h.Set("Content-Type", kind)
			}
			static.ServeHTTP(w, r)
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Key")), []byte(s.key)) != 1 {
			fail(w, http.StatusForbidden, "Dieses Fenster gehört nicht mehr zum Programm. Starte es neu.")
			return
		}
		api.ServeHTTP(w, r)
	})
}

func answer(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(value)
}

func fail(w http.ResponseWriter, code int, text string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": text})
}

func (s *server) state(w http.ResponseWriter, _ *http.Request) {
	settings := json.RawMessage("{}")
	s.settings.Lock()
	if data, err := os.ReadFile(s.settingsPath()); err == nil && json.Valid(data) {
		settings = data
	}
	s.settings.Unlock()
	answer(w, map[string]any{"version": strings.TrimSpace(versionFile), "account": s.github.account(), "settings": settings})
}

func (s *server) settingsPath() string { return filepath.Join(s.dir, "settings.json") }

// saveSettings speichert, was die Oberfläche sich merken will. Token stehen nie darin.
func (s *server) saveSettings(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 10_000_000))
	if err != nil || !json.Valid(data) {
		fail(w, http.StatusBadRequest, "Die Einstellungen ließen sich nicht lesen.")
		return
	}
	s.settings.Lock()
	defer s.settings.Unlock()
	next := s.settingsPath() + ".new"
	if err = os.WriteFile(next, data, 0o600); err == nil {
		err = os.Rename(next, s.settingsPath())
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Die Einstellungen ließen sich nicht speichern: "+err.Error())
		return
	}
	answer(w, map[string]bool{"ok": true})
}

// setSending merkt sich, ob ein Upload läuft: Dann fragt das Fenster vor dem Schließen nach, und der Computer bleibt wach.
func setSending(w http.ResponseWriter, r *http.Request) {
	var on bool
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 100)).Decode(&on) != nil {
		fail(w, http.StatusBadRequest, "Unbekannte Angabe.")
		return
	}
	sending.Store(on)
	keepAwake(on)
	answer(w, map[string]bool{"ok": true})
}

// alive hält die Verbindung, solange das Fenster offen ist.
func (s *server) alive(w http.ResponseWriter, r *http.Request) {
	s.windows.Add(1)
	defer func() {
		s.windows.Add(-1)
		select {
		case s.left <- struct{}{}:
		default:
		}
	}()
	flush := http.NewResponseController(w)
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	for {
		if _, err := io.WriteString(w, "."); err != nil || flush.Flush() != nil {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}

// wait ersetzt die Uhr des Browsers. Der weckt ein Fenster im Hintergrund sonst nur noch einmal in der Minute.
func wait(w http.ResponseWriter, r *http.Request) {
	ms, _ := strconv.Atoi(r.URL.Query().Get("ms"))
	select {
	case <-r.Context().Done():
	case <-time.After(time.Duration(min(max(ms, 0), 60_000)) * time.Millisecond):
		answer(w, map[string]bool{"ok": true})
	}
}

const maxFile = 1_000_000

var web = &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(r *http.Request, via []*http.Request) error {
	if r.URL.Scheme != "https" || len(via) > 5 {
		return fmt.Errorf("unerlaubte Weiterleitung")
	}
	return nil
}}

// fetch holt eine einzelne Datei von einem Link, ohne Anmeldung.
func fetch(w http.ResponseWriter, r *http.Request) {
	u, err := url.Parse(r.URL.Query().Get("url"))
	if err != nil || u.Scheme != "https" && !dev || u.Host == "" || u.User != nil {
		fail(w, http.StatusBadRequest, "Es gehen nur Links mit https.")
		return
	}
	request, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, rawAddress(u.String()), nil)
	request.Header.Set("User-Agent", "bastion-community-upload")
	response, err := web.Do(request)
	if err != nil {
		fail(w, http.StatusBadGateway, "Die Adresse ist nicht erreichbar.")
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		fail(w, response.StatusCode, fmt.Sprintf("Unter der Adresse gibt es keine Datei (Antwort %d).", response.StatusCode))
		return
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxFile+1))
	if err != nil {
		fail(w, http.StatusBadGateway, "Der Download ist abgebrochen.")
		return
	}
	if len(data) > maxFile {
		fail(w, http.StatusRequestEntityTooLarge, "Die Datei ist größer als 1 MB, das ist kein Skript.")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-File-Type", response.Header.Get("Content-Type"))
	_, _ = w.Write(data)
}
