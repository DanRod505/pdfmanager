// Central de Programas — instala, abre e atualiza os programas da equipe.
//
// Lê uma lista on-line (catálogo) e mantém os programas numa pasta do próprio
// usuário, sem precisar de administrador. A janela é uma página local servida
// só em 127.0.0.1 e protegida por um código sorteado a cada execução.
package main

import (
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

//go:embed ui
var uiFS embed.FS

// version é preenchida na compilação (-X main.version=...).
var version = "0.0.0"

const (
	appName        = "Central de Programas"
	dirName        = "CentralDeProgramas"
	exeName        = "CentralDeProgramas.exe"
	preferredPort  = 47320
	defaultCatalog = "https://github.com/DanRod505/pdfmanager/releases/download/catalogo/catalog.json"
)

// session fica gravada em disco para uma segunda execução encontrar a primeira.
type session struct {
	Port    int    `json:"port"`
	Token   string `json:"token"`
	Version string `json:"version"`
}

func main() {
	data := flag.String("data", defaultDataDir(), "pasta onde os programas ficam")
	catalog := flag.String("catalog", defaultCatalog, "endereço do catálogo")
	noBrowser := flag.Bool("no-browser", false, "não abrir a janela")
	keep := flag.Bool("keep", false, "continuar ativo com a janela fechada")
	noInstall := flag.Bool("no-install", false, "não copiar a Central para a pasta de programas")
	flag.Parse()

	if err := os.MkdirAll(*data, 0o755); err != nil {
		log.Fatal(err)
	}
	st := loadStore(*data)

	// Primeira execução (ex.: da pasta Downloads): instala e continua pela cópia.
	if canSelfInstall && !*noInstall {
		if started := selfInstall(st, os.Args[1:]); started {
			return
		}
	}

	sessionFile := filepath.Join(*data, "session.json")
	if s, ok := readSession(sessionFile); ok {
		if s.Version == version {
			if !*noBrowser {
				openBrowser(s.url())
			}
			return
		}
		// versão antiga ainda aberta: pede para encerrar e assume o lugar
		s.post("quit")
		time.Sleep(700 * time.Millisecond)
	}

	token := os.Getenv("CENTRAL_TOKEN") // herdado ao reiniciar depois de se atualizar
	if len(token) != 48 {
		b := make([]byte, 24)
		if _, err := rand.Read(b); err != nil {
			log.Fatal(err)
		}
		token = hex.EncodeToString(b)
	}

	ln := listen()
	s := session{Port: ln.Addr().(*net.TCPAddr).Port, Token: token, Version: version}
	if b, err := json.Marshal(s); err == nil {
		_ = os.WriteFile(sessionFile, b, 0o600)
	}

	m := newManager(st, *catalog)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second}
	a := &api{m: m, s: s, srv: srv, sessionFile: sessionFile}
	srv.Handler = a.handler()

	go m.cleanup()
	go m.refresh()
	if !*keep {
		go a.watchdog()
	}
	logf("%s %s iniciada na porta %d", appName, version, s.Port)
	if !*noBrowser {
		go func() {
			time.Sleep(200 * time.Millisecond)
			openBrowser(s.url())
		}()
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	select {} // quem fechou o servidor encerra o processo
}

func listen() net.Listener {
	for i := 0; i < 10; i++ {
		if ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", preferredPort)); err == nil {
			return ln
		}
		// logo após uma atualização a versão anterior ainda pode estar saindo
		if os.Getenv("CENTRAL_TOKEN") == "" {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	return ln
}

func (s session) url() string { return fmt.Sprintf("http://127.0.0.1:%d/?t=%s", s.Port, s.Token) }

func (s session) post(op string) bool {
	req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/api/%s", s.Port, op), nil)
	req.Header.Set("X-Token", s.Token)
	c := http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := c.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode < 300
}

func readSession(file string) (session, bool) {
	var s session
	b, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(b, &s) != nil || s.Port == 0 {
		return s, false
	}
	return s, s.post("hello")
}

// ---------------------------------------------------------------- servidor local

type api struct {
	m           *manager
	s           session
	srv         *http.Server
	sessionFile string
	windows     atomic.Int64 // janelas abertas agora
	lastSeen    atomic.Int64 // última vez que havia uma
}

func (a *api) handler() http.Handler {
	ui, err := fs.Sub(uiFS, "ui")
	if err != nil {
		log.Fatal(err)
	}
	types := map[string]string{".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}
	host := fmt.Sprintf("127.0.0.1:%d", a.s.Port)

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		b, err := fs.ReadFile(ui, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("Content-Type", types[filepath.Ext(name)])
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
		_, _ = w.Write(b)
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		tok := r.Header.Get("X-Token")
		op := strings.TrimPrefix(r.URL.Path, "/api/")
		if r.Method != http.MethodPost || subtle.ConstantTimeCompare([]byte(tok), []byte(a.s.Token)) != 1 {
			http.Error(w, "não autorizado", http.StatusForbidden)
			return
		}
		if op == "hold" {
			a.hold(w, r)
			return
		}
		a.call(w, op, r.URL.Query().Get("id"))
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host { // impede que um site use outro nome para chegar aqui
			http.Error(w, "endereço inválido", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// hold fica aberto enquanto a janela existir. Quando ela fecha, a conexão cai e
// a Central sabe que pode encerrar.
func (a *api) hold(w http.ResponseWriter, r *http.Request) {
	a.windows.Add(1)
	defer func() {
		a.lastSeen.Store(time.Now().Unix())
		a.windows.Add(-1)
	}()
	w.WriteHeader(http.StatusOK)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	<-r.Context().Done()
}

func (a *api) call(w http.ResponseWriter, op, id string) {
	var err error
	switch op {
	case "hello", "state":
	case "report":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"system": osVersion(), "log": logLines()})
		return
	case "refresh":
		a.m.refresh()
	case "install":
		err = a.m.startInstall(id)
	case "open":
		err = a.m.open(id)
	case "remove":
		err = a.m.remove(id)
	case "quit":
		w.WriteHeader(http.StatusNoContent)
		go a.exit(nil)
		return
	case "restart":
		exe := a.m.st.selfPath()
		if _, e := os.Stat(exe); e != nil {
			err = errors.New("A Central atualizada não foi encontrada. Abra pelo atalho.")
			break
		}
		w.WriteHeader(http.StatusNoContent)
		go a.exit(func() {
			args := append(append([]string{}, os.Args[1:]...), "-no-browser")
			cmd := exec.Command(exe, args...)
			cmd.Env = append(os.Environ(), "CENTRAL_TOKEN="+a.s.Token)
			_ = cmd.Start()
		})
		return
	default:
		http.NotFound(w, nil)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}
	_ = json.NewEncoder(w).Encode(a.m.view())
}

func (a *api) exit(before func()) {
	time.Sleep(150 * time.Millisecond) // deixa a resposta sair
	_ = os.Remove(a.sessionFile)
	_ = a.srv.Close()
	if before != nil {
		before()
	}
	os.Exit(0)
}

// watchdog encerra o processo quando a janela é fechada, mas nunca no meio de
// um download.
func (a *api) watchdog() {
	a.lastSeen.Store(time.Now().Add(3 * time.Minute).Unix()) // tempo para a janela abrir
	for {
		time.Sleep(2 * time.Second)
		if a.windows.Load() == 0 && !a.m.busy() && time.Now().Unix()-a.lastSeen.Load() > 6 {
			a.exit(nil)
		}
	}
}

// ---------------------------------------------------------------- utilidades

func defaultDataDir() string {
	if d := os.Getenv("LOCALAPPDATA"); d != "" {
		return filepath.Join(d, dirName)
	}
	d, err := os.UserConfigDir()
	if err != nil {
		d = os.TempDir()
	}
	return filepath.Join(d, dirName)
}

// checkURL só aceita HTTPS (ou o próprio computador, para testes).
func checkURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if u.Scheme == "https" || (u.Scheme == "http" && u.Hostname() == "127.0.0.1") {
		return nil
	}
	return errors.New("endereço sem HTTPS recusado")
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// openBrowser abre em janela própria no Edge/Chrome; senão, no navegador padrão.
func openBrowser(u string) {
	for _, p := range appBrowsers() {
		if filepath.IsAbs(p) {
			if _, err := os.Stat(p); err != nil {
				continue
			}
		} else if lp, err := exec.LookPath(p); err == nil {
			p = lp
		} else {
			continue
		}
		if exec.Command(p, "--app="+u, "--window-size=900,720").Start() == nil {
			return
		}
	}
	switch runtime.GOOS {
	case "windows":
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
	case "darwin":
		_ = exec.Command("open", u).Start()
	default:
		_ = exec.Command("xdg-open", u).Start()
	}
}

func appBrowsers() []string {
	switch runtime.GOOS {
	case "windows":
		var list []string
		for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
			if base := os.Getenv(env); base != "" {
				list = append(list,
					filepath.Join(base, `Microsoft\Edge\Application\msedge.exe`),
					filepath.Join(base, `Google\Chrome\Application\chrome.exe`))
			}
		}
		return list
	case "darwin":
		return []string{"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"}
	default:
		return []string{"google-chrome", "chromium", "chromium-browser", "microsoft-edge"}
	}
}
