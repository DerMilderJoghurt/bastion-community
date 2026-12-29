package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// clientID gehört zur GitHub-App „Bastion RMM Community“. Sie ist öffentlich, dieselbe App benutzt Bastion.
const clientID = "Iv23ligRqPDIyrR51fCw"

var errLost = errors.New("Die Anmeldung bei GitHub gilt nicht mehr. Melde dich noch einmal an.")

type login struct {
	Token, Refresh string
	Expires        time.Time
	Name           string
	ID             int64
	Manual         bool // von Hand eingetragener Token
}

// github hält die Anmeldung. Der Token bleibt im Programm und im Schlüsselspeicher des Systems, die Oberfläche bekommt ihn nie.
type github struct {
	mutex  sync.Mutex
	login  *login
	device string
}

func newGitHub() *github {
	g := &github{}
	if data, err := loadSecret(); err == nil && len(data) > 0 {
		var l login
		if json.Unmarshal(data, &l) == nil && l.Token != "" {
			g.login = &l
		}
	}
	return g
}

func (g *github) account() any {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if g.login == nil {
		return nil
	}
	return map[string]any{"login": g.login.Name, "id": g.login.ID, "manual": g.login.Manual}
}

// keep merkt sich eine Anmeldung. nil meldet ab.
func (g *github) keep(l *login) error {
	g.login = l
	if l == nil {
		return deleteSecret()
	}
	data, _ := json.Marshal(l)
	return saveSecret(data)
}

type tokenAnswer struct {
	Token    string `json:"access_token"`
	Refresh  string `json:"refresh_token"`
	Expires  int    `json:"expires_in"`
	Error    string `json:"error"`
	Interval int    `json:"interval"`
	Device   string `json:"device_code"`
	Code     string `json:"user_code"`
	Page     string `json:"verification_uri"`
}

func post(path string, form url.Values) (*tokenAnswer, error) {
	form.Set("client_id", clientID)
	request, _ := http.NewRequest(http.MethodPost, webURL+path, strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Accept", "application/json")
	response, err := web.Do(request)
	if err != nil {
		return nil, errors.New("GitHub ist gerade nicht erreichbar.")
	}
	defer response.Body.Close()
	var a tokenAnswer
	if json.NewDecoder(io.LimitReader(response.Body, 100_000)).Decode(&a) != nil {
		return nil, errors.New("GitHub hat nicht wie erwartet geantwortet.")
	}
	return &a, nil
}

func from(a *tokenAnswer) *login {
	l := &login{Token: a.Token, Refresh: a.Refresh}
	if a.Expires > 0 {
		l.Expires = time.Now().Add(time.Duration(a.Expires) * time.Second)
	}
	return l
}

// token gibt einen gültigen Token. Läuft er bald ab, holt es vorher einen neuen. Leer = nicht angemeldet.
func (g *github) token() (string, error) {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	l := g.login
	if l == nil {
		return "", nil
	}
	if l.Expires.IsZero() || time.Until(l.Expires) > 5*time.Minute {
		return l.Token, nil
	}
	if l.Refresh == "" {
		_ = g.keep(nil)
		return "", errLost
	}
	a, err := post("/login/oauth/access_token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {l.Refresh}})
	if err != nil {
		return "", err
	}
	if a.Token == "" {
		_ = g.keep(nil)
		return "", errLost
	}
	next := from(a)
	next.Name, next.ID = l.Name, l.ID
	if next.Refresh == "" {
		next.Refresh = l.Refresh
	}
	// Klappt nur das Speichern nicht, gilt die Anmeldung bis zum Beenden.
	_ = g.keep(next)
	return next.Token, nil
}

func call(method, path, token string, body io.Reader, accept string) (*http.Response, error) {
	request, err := http.NewRequest(method, apiURL+path, body)
	if err != nil {
		return nil, err
	}
	if accept == "" {
		accept = "application/vnd.github+json"
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	request.Header.Set("User-Agent", "bastion-community-upload")
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	return web.Do(request)
}

// Schreiben darf die Oberfläche nur Issues und deren Kommentare.
var writable = regexp.MustCompile(`^/repos/[\w.-]+/[\w.-]+/issues(?:/\d+(?:/comments)?|/comments/\d+)?$`)

func (g *github) proxy(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.EscapedPath(), "/api/gh")
	if r.Method != http.MethodGet && !writable.MatchString(path) || strings.Contains(path, "..") {
		fail(w, http.StatusForbidden, "Das darf dieses Programm nicht.")
		return
	}
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1_000_000))
	if err != nil {
		fail(w, http.StatusRequestEntityTooLarge, "Das ist zu groß.")
		return
	}
	token, err := g.token()
	if errors.Is(err, errLost) || r.Method != http.MethodGet && err == nil && token == "" {
		fail(w, http.StatusUnauthorized, errLost.Error())
		return
	} else if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	send := func(token string) (*http.Response, error) {
		var reader io.Reader
		if len(body) > 0 {
			reader = bytes.NewReader(body)
		}
		return call(r.Method, path, token, reader, r.Header.Get("Accept"))
	}
	response, err := send(token)
	// Manche Organisationen sperren fremde Token auch für ihre öffentlichen Repositorys. Ohne Anmeldung geht es dann.
	if err == nil && r.Method == http.MethodGet && token != "" && (response.StatusCode == http.StatusForbidden || response.StatusCode == http.StatusNotFound) && response.Header.Get("Retry-After") == "" && response.Header.Get("X-RateLimit-Remaining") != "0" {
		if open, e := send(""); e == nil && open.StatusCode == http.StatusOK {
			_ = response.Body.Close()
			response = open
		} else if e == nil {
			_ = open.Body.Close()
		}
	}
	if err != nil {
		fail(w, http.StatusBadGateway, "GitHub ist gerade nicht erreichbar.")
		return
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized {
		g.mutex.Lock()
		if g.login != nil && g.login.Token == token {
			_ = g.keep(nil)
		}
		g.mutex.Unlock()
		fail(w, http.StatusUnauthorized, errLost.Error())
		return
	}
	for _, name := range []string{"Content-Type", "Retry-After", "X-RateLimit-Remaining", "X-RateLimit-Reset"} {
		if v := response.Header.Get(name); v != "" {
			w.Header().Set(name, v)
		}
	}
	w.WriteHeader(response.StatusCode)
	_, _ = io.Copy(w, response.Body)
}

// deleteIssue löscht ein eigenes Issue ganz, samt altem Inhalt. Das kann GitHub nur über GraphQL, und nur dem Besitzer des Repositorys erlaubt es das.
func (g *github) deleteIssue(w http.ResponseWriter, r *http.Request) {
	path := "/repos/" + r.PathValue("owner") + "/" + r.PathValue("repo") + "/issues/" + r.PathValue("number")
	if !writable.MatchString(path) || strings.Contains(path, "..") {
		fail(w, http.StatusBadRequest, "Dieses Issue gibt es nicht.")
		return
	}
	token, err := g.token()
	if errors.Is(err, errLost) || err == nil && token == "" {
		fail(w, http.StatusUnauthorized, errLost.Error())
		return
	} else if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	// ask liefert false, wenn die Antwort schon geschrieben ist.
	ask := func(method, path string, body io.Reader, into any) bool {
		response, err := call(method, path, token, body, "")
		if err != nil {
			fail(w, http.StatusBadGateway, "GitHub ist gerade nicht erreichbar.")
			return false
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			for _, name := range []string{"Retry-After", "X-RateLimit-Remaining", "X-RateLimit-Reset"} {
				if v := response.Header.Get(name); v != "" {
					w.Header().Set(name, v)
				}
			}
			fail(w, response.StatusCode, "GitHub hat mit "+strconv.Itoa(response.StatusCode)+" geantwortet.")
			return false
		}
		if json.NewDecoder(io.LimitReader(response.Body, 5_000_000)).Decode(into) != nil {
			fail(w, http.StatusBadGateway, "Die Antwort von GitHub war unverständlich.")
			return false
		}
		return true
	}
	var issue struct {
		Node string `json:"node_id"`
		User struct {
			ID int64 `json:"id"`
		} `json:"user"`
		Pull json.RawMessage `json:"pull_request"`
	}
	if !ask(http.MethodGet, path, nil, &issue) {
		return
	}
	g.mutex.Lock()
	own := g.login != nil && g.login.ID == issue.User.ID
	g.mutex.Unlock()
	if !own || issue.Pull != nil {
		fail(w, http.StatusForbidden, "Löschen geht nur bei eigenen Einträgen.")
		return
	}
	query, _ := json.Marshal(map[string]any{"query": "mutation($id:ID!){deleteIssue(input:{issueId:$id}){repository{id}}}", "variables": map[string]string{"id": issue.Node}})
	var result struct {
		Data struct {
			Done *struct{} `json:"deleteIssue"`
		} `json:"data"`
		Errors []struct {
			Type string `json:"type"`
		} `json:"errors"`
	}
	if !ask(http.MethodPost, "/graphql", bytes.NewReader(query), &result) {
		return
	}
	switch {
	case result.Data.Done != nil && len(result.Errors) == 0:
		answer(w, map[string]bool{"deleted": true})
	case len(result.Errors) > 0 && result.Errors[0].Type == "RATE_LIMITED":
		w.Header().Set("Retry-After", "60")
		fail(w, http.StatusTooManyRequests, "GitHub nimmt gerade nichts mehr an.")
	default:
		answer(w, map[string]bool{"deleted": false})
	}
}

// who fragt GitHub, zu wem der Token gehört, und merkt sich die Anmeldung.
func (g *github) who(l *login) error {
	response, err := call(http.MethodGet, "/user", l.Token, nil, "")
	if err != nil {
		return errors.New("GitHub ist gerade nicht erreichbar.")
	}
	defer response.Body.Close()
	var me struct {
		ID    int64  `json:"id"`
		Login string `json:"login"`
	}
	if response.StatusCode != http.StatusOK || json.NewDecoder(response.Body).Decode(&me) != nil || me.ID <= 0 {
		return errors.New("GitHub nimmt diesen Token nicht an.")
	}
	l.Name, l.ID = me.Login, me.ID
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if err := g.keep(l); err != nil {
		return errors.New("Angemeldet, aber die Anmeldung ließ sich nicht speichern. Beim nächsten Start musst du dich neu anmelden.")
	}
	return nil
}

func (s *server) login(w http.ResponseWriter, _ *http.Request) {
	a, err := post("/login/device/code", url.Values{})
	if err != nil {
		fail(w, http.StatusBadGateway, err.Error())
		return
	}
	if a.Device == "" || a.Code == "" {
		fail(w, http.StatusBadGateway, "GitHub hat keinen Code geschickt. Versuche es später noch einmal.")
		return
	}
	s.github.mutex.Lock()
	s.github.device = a.Device
	s.github.mutex.Unlock()
	answer(w, map[string]any{"code": a.Code, "page": a.Page, "interval": max(a.Interval, 5), "expires": a.Expires})
}

func (s *server) loginPoll(w http.ResponseWriter, _ *http.Request) {
	g := s.github
	g.mutex.Lock()
	device := g.device
	g.mutex.Unlock()
	a, err := post("/login/oauth/access_token", url.Values{"device_code": {device}, "grant_type": {"urn:ietf:params:oauth:grant-type:device_code"}})
	if err != nil {
		answer(w, map[string]any{"pending": true}) // kurz kein Netz, der Code gilt weiter
		return
	}
	switch {
	case a.Token != "":
		if err := g.who(from(a)); err != nil && g.account() == nil {
			fail(w, http.StatusBadGateway, err.Error())
			return
		}
		answer(w, map[string]any{"account": g.account()})
	case a.Error == "authorization_pending":
		answer(w, map[string]any{"pending": true})
	case a.Error == "slow_down":
		answer(w, map[string]any{"pending": true, "interval": max(a.Interval, 10)})
	case a.Error == "access_denied":
		fail(w, http.StatusBadRequest, "Auf GitHub wurde abgelehnt.")
	case a.Error == "expired_token":
		fail(w, http.StatusBadRequest, "Der Code ist abgelaufen. Beginne noch einmal von vorn.")
	default:
		fail(w, http.StatusBadRequest, "GitHub hat die Anmeldung nicht angenommen. Versuche es später noch einmal.")
	}
}

func (s *server) loginToken(w http.ResponseWriter, r *http.Request) {
	var form struct{ Token string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 10_000)).Decode(&form) != nil || !regexp.MustCompile(`^[\w.-]{20,1000}$`).MatchString(strings.TrimSpace(form.Token)) {
		fail(w, http.StatusBadRequest, "Das sieht nicht nach einem Token von GitHub aus. Er beginnt meist mit „github_pat_“.")
		return
	}
	if err := s.github.who(&login{Token: strings.TrimSpace(form.Token), Manual: true}); err != nil && s.github.account() == nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	answer(w, map[string]any{"account": s.github.account()})
}

func (s *server) logout(w http.ResponseWriter, _ *http.Request) {
	s.github.mutex.Lock()
	_ = s.github.keep(nil)
	s.github.mutex.Unlock()
	answer(w, map[string]bool{"ok": true})
}
