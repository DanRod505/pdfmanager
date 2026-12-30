package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mattn/go-ieproxy"
)

// ---------------------------------------------------------------- catálogo

type pkg struct {
	Version string   `json:"version"`
	Notes   []string `json:"notes"`
	URL     string   `json:"url"`
	SHA256  string   `json:"sha256"`
	Size    int64    `json:"size"`
	Kind    string   `json:"kind"` // "exe" (padrão) ou "zip"
	Exe     string   `json:"exe"`  // arquivo a executar
}

type appEntry struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon"` // data:image/svg+xml;...
	pkg
}

// support diz para onde vão os relatos de problema ("" = copiar ou salvar).
type support struct {
	Type  string `json:"type"` // whatsapp, email ou link
	Value string `json:"value"`
}

type catalogDoc struct {
	Schema   int        `json:"schema"`
	Support  support    `json:"support"`
	Launcher pkg        `json:"launcher"`
	Apps     []appEntry `json:"apps"`
}

var (
	idRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,40}$`)
	verRe = regexp.MustCompile(`^\d+(\.\d+){0,3}$`)
	shaRe = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func (p pkg) valid() bool {
	return verRe.MatchString(p.Version) && shaRe.MatchString(p.SHA256) && checkURL(p.URL) == nil &&
		p.Exe != "" && filepath.IsLocal(filepath.FromSlash(p.Exe))
}

// newer informa se a versão a é maior que b (comparação numérica por partes).
func newer(a, b string) bool {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(x) || i < len(y); i++ {
		var p, q int
		if i < len(x) {
			p, _ = strconv.Atoi(x[i])
		}
		if i < len(y) {
			q, _ = strconv.Atoi(y[i])
		}
		if p != q {
			return p > q
		}
	}
	return false
}

// ---------------------------------------------------------------- estado em disco

type installed struct {
	Version     string `json:"version"`
	Exe         string `json:"exe"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
}

type store struct {
	dir      string
	Launcher string                `json:"launcher"` // versão da Central instalada
	Apps     map[string]*installed `json:"apps"`
}

func loadStore(dir string) *store {
	s := &store{dir: dir}
	if b, err := os.ReadFile(filepath.Join(dir, "state.json")); err == nil {
		_ = json.Unmarshal(b, s)
	}
	if s.Apps == nil {
		s.Apps = map[string]*installed{}
	}
	return s
}

func (s *store) save() error {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(s.dir, "state.json"), b)
}

func writeAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (s *store) selfPath() string           { return filepath.Join(s.dir, exeName) }
func (s *store) appDir(id, v string) string { return filepath.Join(s.dir, "apps", id, v) }
func (s *store) exePath(id string) string {
	a := s.Apps[id]
	return filepath.Join(s.appDir(id, a.Version), filepath.FromSlash(a.Exe))
}

// ---------------------------------------------------------------- gerenciador

type job struct {
	done, total int64
	err         string
	running     bool
}

type manager struct {
	mu       sync.Mutex
	st       *store
	url      string
	cat      catalogDoc
	online   bool
	checking bool
	checked  time.Time
	jobs     map[string]*job
	selfNew  string // versão da Central já baixada, esperando reabrir
	selfBusy bool
	http     *http.Client
}

func newManager(st *store, url string) *manager {
	m := &manager{st: st, url: url, jobs: map[string]*job{}}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = ieproxy.GetProxyFunc() // respeita o proxy configurado no Windows
	tr.ResponseHeaderTimeout = 30 * time.Second
	m.http = &http.Client{Transport: tr, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 8 {
			return errors.New("redirecionamentos demais")
		}
		return checkURL(r.URL.String())
	}}
	// última lista conhecida: permite usar a Central sem internet
	if b, err := os.ReadFile(filepath.Join(st.dir, "catalog.json")); err == nil {
		_ = json.Unmarshal(b, &m.cat)
	}
	return m
}

func (m *manager) refresh() {
	m.mu.Lock()
	if m.checking {
		m.mu.Unlock()
		return
	}
	m.checking = true
	m.mu.Unlock()

	doc, raw, err := m.fetchCatalog()

	m.mu.Lock()
	m.checking = false
	m.online = err == nil
	if err != nil {
		logf("catálogo: %v", err)
		m.mu.Unlock()
		return
	}
	m.cat = doc
	m.checked = time.Now()
	for _, j := range m.jobs { // erros antigos deixam de valer
		if !j.running {
			j.err = ""
		}
	}
	_ = writeAtomic(filepath.Join(m.st.dir, "catalog.json"), raw)
	m.mu.Unlock()
	go m.updateSelf()
}

func (m *manager) fetchCatalog() (doc catalogDoc, raw []byte, err error) {
	if err = checkURL(m.url); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", m.url, nil)
	if err != nil {
		return
	}
	req.Header.Set("Cache-Control", "no-cache")
	resp, err := m.http.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		err = fmt.Errorf("resposta %d", resp.StatusCode)
		return
	}
	if raw, err = io.ReadAll(io.LimitReader(resp.Body, 4<<20)); err != nil {
		return
	}
	if err = json.Unmarshal(raw, &doc); err != nil {
		return
	}
	ok := doc.Apps[:0]
	for _, a := range doc.Apps {
		if idRe.MatchString(a.ID) && a.valid() {
			ok = append(ok, a)
		}
	}
	doc.Apps = ok
	return
}

type appView struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Icon        string   `json:"icon"`
	Latest      string   `json:"latest"`
	Installed   string   `json:"installed"`
	Update      bool     `json:"update"`
	Notes       []string `json:"notes"`
	Size        int64    `json:"size"`
	Busy        bool     `json:"busy"`
	Progress    float64  `json:"progress"`
	Error       string   `json:"error"`
}

type stateView struct {
	Version     string    `json:"version"`
	SelfUpdated string    `json:"selfUpdated"`
	Online      bool      `json:"online"`
	Checking    bool      `json:"checking"`
	Checked     int64     `json:"checked"`
	Support     support   `json:"support"`
	Apps        []appView `json:"apps"`
}

func (m *manager) view() stateView {
	m.mu.Lock()
	defer m.mu.Unlock()
	v := stateView{Version: version, Support: m.cat.Support, SelfUpdated: m.selfNew, Online: m.online, Checking: m.checking, Apps: []appView{}}
	if !m.checked.IsZero() {
		v.Checked = m.checked.UnixMilli()
	}
	seen := map[string]bool{}
	add := func(a appView) {
		if j := m.jobs[a.ID]; j != nil {
			a.Busy, a.Error = j.running, j.err
			if j.total > 0 {
				a.Progress = float64(j.done) / float64(j.total)
			}
		}
		seen[a.ID] = true
		v.Apps = append(v.Apps, a)
	}
	for _, c := range m.cat.Apps {
		a := appView{ID: c.ID, Name: c.Name, Description: c.Description, Icon: c.Icon, Latest: c.Version, Notes: c.Notes, Size: c.Size}
		if i := m.st.Apps[c.ID]; i != nil {
			a.Installed = i.Version
			a.Update = newer(c.Version, i.Version)
		}
		add(a)
	}
	for id, i := range m.st.Apps { // instalado, mas fora da lista atual
		if !seen[id] {
			add(appView{ID: id, Name: i.Name, Description: i.Description, Icon: i.Icon, Latest: i.Version, Installed: i.Version})
		}
	}
	return v
}

func (m *manager) busy() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.selfBusy {
		return true
	}
	for _, j := range m.jobs {
		if j.running {
			return true
		}
	}
	return false
}

func (m *manager) entry(id string) (appEntry, bool) {
	for _, a := range m.cat.Apps {
		if a.ID == id {
			return a, true
		}
	}
	return appEntry{}, false
}

func (m *manager) startInstall(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.entry(id)
	if !ok || !a.valid() {
		return errors.New("Programa não encontrado na lista.")
	}
	if j := m.jobs[id]; j != nil && j.running {
		return nil
	}
	j := &job{running: true, total: a.Size}
	m.jobs[id] = j
	go func() {
		err := m.install(a, j)
		m.mu.Lock()
		j.running = false
		if err != nil {
			logf("instalar %s: %v", id, err)
			j.err = friendly(err)
		}
		m.mu.Unlock()
		if err == nil {
			m.cleanup()
		}
	}()
	return nil
}

func (m *manager) install(a appEntry, j *job) error {
	tmp, err := m.download(a.pkg, func(n int64) { m.mu.Lock(); j.done = n; m.mu.Unlock() })
	if err != nil {
		return err
	}
	defer os.Remove(tmp)

	// monta numa pasta provisória e só então troca: nunca fica pela metade
	dst := m.st.appDir(a.ID, a.Version)
	stage := dst + ".parcial"
	_ = os.RemoveAll(stage)
	if err = os.MkdirAll(stage, 0o755); err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	exe := filepath.Join(stage, filepath.FromSlash(a.Exe))
	if a.Kind == "zip" {
		err = unzip(tmp, stage)
	} else {
		err = copyFile(tmp, exe)
	}
	if err != nil {
		return err
	}
	if fi, e := os.Stat(exe); e != nil || fi.IsDir() {
		return errBlocked
	}
	_ = os.Chmod(exe, 0o755)
	if _, e := os.Stat(dst); e == nil { // reinstalação da mesma versão
		if e = discard(dst); e != nil {
			return errInUse
		}
	}
	if err = os.Rename(stage, dst); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	logf("%s %s instalado", a.ID, a.Version)
	m.st.Apps[a.ID] = &installed{Version: a.Version, Exe: a.Exe, Name: a.Name, Description: a.Description, Icon: a.Icon}
	return m.st.save()
}

var (
	errHash    = errors.New("arquivo baixado não confere")
	errBlocked = errors.New("arquivo bloqueado")
	errInUse   = errors.New("programa aberto")
)

func friendly(err error) string {
	switch {
	case errors.Is(err, errHash):
		return "O arquivo baixado veio incompleto ou alterado e foi descartado. Tente de novo."
	case errors.Is(err, errBlocked):
		return "O arquivo sumiu depois de baixado. O antivírus pode ter bloqueado."
	case errors.Is(err, errInUse):
		return "Feche o programa e tente de novo."
	case errors.Is(err, os.ErrPermission):
		return "O Windows não permitiu gravar o arquivo. O antivírus pode ter bloqueado."
	}
	if strings.Contains(err.Error(), "no space") || strings.Contains(err.Error(), "not enough space") {
		return "Não há espaço livre no disco."
	}
	return "Não foi possível baixar. Verifique a internet e tente de novo."
}

// download baixa para um arquivo temporário e confere tamanho e SHA-256.
func (m *manager) download(p pkg, progress func(int64)) (string, error) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stall := time.AfterFunc(60*time.Second, cancel) // sem receber nada por 60 s: desiste
	defer stall.Stop()

	req, err := http.NewRequestWithContext(ctx, "GET", p.URL, nil)
	if err != nil {
		return "", err
	}
	resp, err := m.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("resposta %d", resp.StatusCode)
	}
	f, err := os.CreateTemp(m.st.dir, "baixando-*")
	if err != nil {
		return "", err
	}
	fail := func(e error) (string, error) { f.Close(); os.Remove(f.Name()); return "", e }
	h := sha256.New()
	buf := make([]byte, 256<<10)
	var n int64
	for {
		k, e := resp.Body.Read(buf)
		if k > 0 {
			stall.Reset(60 * time.Second)
			if _, we := f.Write(buf[:k]); we != nil {
				return fail(we)
			}
			h.Write(buf[:k])
			n += int64(k)
			if p.Size > 0 && n > p.Size {
				return fail(errHash)
			}
			progress(n)
		}
		if e == io.EOF {
			break
		}
		if e != nil {
			return fail(e)
		}
	}
	if hex.EncodeToString(h.Sum(nil)) != p.SHA256 {
		return fail(errHash)
	}
	if err = f.Close(); err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

func unzip(src, dst string) error {
	z, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer z.Close()
	for _, e := range z.File {
		name := filepath.FromSlash(e.Name)
		if !filepath.IsLocal(name) || e.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("caminho inválido no pacote: %s", e.Name)
		}
		out := filepath.Join(dst, name)
		if e.FileInfo().IsDir() {
			if err = os.MkdirAll(out, 0o755); err != nil {
				return err
			}
			continue
		}
		if err = os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return err
		}
		if err = extract(e, out); err != nil {
			return err
		}
	}
	return nil
}

func extract(e *zip.File, out string) error {
	r, err := e.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.OpenFile(out, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err = io.Copy(w, r); err != nil {
		w.Close()
		return err
	}
	return w.Close()
}

func (m *manager) open(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.st.Apps[id] == nil {
		return errors.New("Instale o programa primeiro.")
	}
	exe := m.st.exePath(id)
	if _, err := os.Stat(exe); err != nil {
		delete(m.st.Apps, id)
		_ = m.st.save()
		return errors.New("O programa não está mais na pasta (o antivírus pode ter removido). Instale de novo.")
	}
	cmd := exec.Command(exe)
	cmd.Dir = filepath.Dir(exe)
	if err := cmd.Start(); err != nil {
		logf("abrir %s: %v", id, err)
		return errors.New("O Windows não deixou abrir o programa. O antivírus pode ter bloqueado.")
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func (m *manager) remove(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !idRe.MatchString(id) || m.st.Apps[id] == nil {
		return errors.New("Programa não instalado.")
	}
	if j := m.jobs[id]; j != nil && j.running {
		return errors.New("Aguarde o fim da instalação.")
	}
	if err := discard(m.st.appDir(id, m.st.Apps[id].Version)); err != nil && !os.IsNotExist(err) {
		return errors.New("Feche o programa antes de remover.")
	}
	delete(m.st.Apps, id)
	delete(m.jobs, id)
	return m.st.save()
}

// discard renomeia antes de apagar: se o programa estiver aberto, o Windows
// recusa a troca de nome e nada é apagado pela metade.
func discard(dir string) error {
	trash := fmt.Sprintf("%s.lixo-%d", dir, time.Now().UnixNano())
	if err := os.Rename(dir, trash); err != nil {
		return err
	}
	_ = os.RemoveAll(trash)
	return nil
}

// cleanup apaga versões antigas que não estejam em uso.
func (m *manager) cleanup() {
	m.mu.Lock()
	defer m.mu.Unlock()
	olds, _ := filepath.Glob(m.st.selfPath() + ".old-*")
	for _, f := range olds {
		_ = os.Remove(f)
	}
	dirs, _ := filepath.Glob(filepath.Join(m.st.dir, "apps", "*", "*"))
	for _, d := range dirs {
		id := filepath.Base(filepath.Dir(d))
		if j := m.jobs[id]; j != nil && j.running {
			continue
		}
		if a := m.st.Apps[id]; a != nil && filepath.Base(d) == a.Version {
			continue
		}
		if strings.Contains(filepath.Base(d), ".lixo-") {
			_ = os.RemoveAll(d)
			continue
		}
		_ = discard(d)
	}
}

// ---------------------------------------------------------------- a própria Central

// updateSelf baixa a versão nova da Central e a deixa pronta para a próxima abertura.
func (m *manager) updateSelf() {
	m.mu.Lock()
	p := m.cat.Launcher
	cur := version
	if m.selfNew != "" {
		cur = m.selfNew
	}
	self, _ := os.Executable()
	if m.selfBusy || !p.valid() || !newer(p.Version, cur) || !samePath(self, m.st.selfPath()) {
		m.mu.Unlock()
		return
	}
	m.selfBusy = true
	m.mu.Unlock()

	tmp, err := m.download(p, func(int64) {})
	if err == nil {
		err = replaceExe(tmp, m.st.selfPath())
		os.Remove(tmp)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.selfBusy = false
	if err != nil {
		logf("atualizar a Central: %v", err)
		return
	}
	m.selfNew = p.Version
	m.st.Launcher = p.Version
	_ = m.st.save()
}

func samePath(a, b string) bool {
	x, e1 := os.Stat(a)
	y, e2 := os.Stat(b)
	return e1 == nil && e2 == nil && os.SameFile(x, y)
}

// replaceExe troca um executável que pode estar em uso: o Windows não deixa
// sobrescrever, mas deixa renomear.
func replaceExe(src, dst string) error {
	next := dst + ".novo"
	if err := copyFile(src, next); err != nil {
		return err
	}
	old := ""
	if _, err := os.Stat(dst); err == nil {
		old = fmt.Sprintf("%s.old-%d", dst, time.Now().UnixNano())
		if err := os.Rename(dst, old); err != nil {
			os.Remove(next)
			return err
		}
	}
	if err := os.Rename(next, dst); err != nil {
		if old != "" {
			_ = os.Rename(old, dst)
		}
		return err
	}
	if old != "" {
		_ = os.Remove(old) // se estiver em uso, a limpeza da próxima abertura apaga
	}
	return nil
}

// selfInstall copia a Central para a pasta de programas, cria os atalhos e
// continua a partir da cópia. Devolve true se a cópia assumiu.
func selfInstall(st *store, args []string) bool {
	self, err := os.Executable()
	if err != nil || samePath(self, st.selfPath()) {
		return false
	}
	dst := st.selfPath()
	if _, err := os.Stat(dst); err != nil || st.Launcher == "" || newer(version, st.Launcher) {
		if err := replaceExe(self, dst); err != nil {
			logf("instalar a Central: %v", err)
			return false // segue funcionando de onde está
		}
		st.Launcher = version
		_ = st.save()
	}
	if err := createShortcuts(dst); err != nil {
		logf("atalhos: %v", err)
	}
	return exec.Command(dst, args...).Start() == nil
}
