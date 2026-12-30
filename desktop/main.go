// PDF Manager — executável local.
//
// Serve a aplicação (embutida no binário) apenas em 127.0.0.1 e abre o
// navegador. Nenhum arquivo é enviado para fora do computador: todo o
// processamento de PDF acontece dentro do navegador, em WebAssembly.
package main

import (
	"crypto/sha256"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

//go:embed all:web
var webFS embed.FS

const preferredPort = 47321

var lastPing atomic.Int64

func main() {
	port := flag.Int("port", preferredPort, "porta local")
	noBrowser := flag.Bool("no-browser", false, "não abrir o navegador automaticamente")
	keep := flag.Bool("keep", false, "manter o servidor ativo mesmo após fechar o navegador")
	flag.Parse()

	// Tipos MIME explícitos: no Windows o registro pode ter valores errados
	// (ex.: .js como text/plain), o que quebraria os módulos e o WebAssembly.
	for ext, typ := range map[string]string{
		".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
		".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
		".wasm": "application/wasm", ".svg": "image/svg+xml", ".json": "application/json",
		".gz": "application/octet-stream", ".bcmap": "application/octet-stream",
		".pfb": "application/octet-stream", ".ttf": "font/ttf", ".icc": "application/octet-stream",
	} {
		_ = mime.AddExtensionType(ext, typ)
	}

	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatal(err)
	}
	// o index.html cita os arquivos pelo hash, então muda a cada versão
	index, err := fs.ReadFile(sub, "index.html")
	if err != nil {
		log.Fatal(err)
	}
	build := fmt.Sprintf("%x", sha256.Sum256(index))
	files := http.FileServer(http.FS(sub))

	mux := http.NewServeMux()
	mux.HandleFunc("/__alive", func(w http.ResponseWriter, r *http.Request) {
		lastPing.Store(time.Now().Unix())
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("/__pdfmanager", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(build))
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		if strings.HasPrefix(r.URL.Path, "/assets/") || strings.HasPrefix(r.URL.Path, "/vendor/") {
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			h.Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})

	ln, url, already := listen(*port, build)
	if already {
		// já existe uma instância aberta: só abre o navegador nela
		fmt.Println("PDF Manager já está em execução:", url)
		if !*noBrowser {
			openBrowser(url)
		}
		return
	}

	fmt.Println("PDF Manager rodando em", url)
	fmt.Println("Seus arquivos são processados apenas neste computador.")
	if !*keep {
		fmt.Println("Feche o navegador para encerrar (ou pressione Ctrl+C).")
	}

	if !*noBrowser {
		go func() {
			time.Sleep(300 * time.Millisecond)
			openBrowser(url)
		}()
	}
	if !*keep {
		go watchdog()
	}

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// listen tenta a porta preferida (para manter as preferências salvas no
// navegador entre execuções) e, se estiver ocupada, usa uma porta livre.
// Só reaproveita outra instância se ela for da mesma versão: depois de uma
// atualização, a antiga pode continuar viva por alguns minutos.
func listen(port int, build string) (net.Listener, string, bool) {
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	ln, err := net.Listen("tcp", addr)
	if err == nil {
		return ln, fmt.Sprintf("http://%s/?desktop=1", addr), false
	}
	// porta ocupada: é outra instância do PDF Manager?
	client := http.Client{Timeout: 800 * time.Millisecond}
	if resp, e := client.Get(fmt.Sprintf("http://%s/__pdfmanager", addr)); e == nil {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		resp.Body.Close()
		if resp.StatusCode == 200 && string(body) == build {
			return nil, fmt.Sprintf("http://%s/?desktop=1", addr), true
		}
	}
	ln, err = net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	return ln, fmt.Sprintf("http://%s/?desktop=1", ln.Addr().String()), false
}

// watchdog encerra o programa alguns minutos depois que a página parou de
// responder (aba/janela fechada). Abas em segundo plano continuam enviando
// sinais, só que com menos frequência — por isso a tolerância é generosa.
func watchdog() {
	start := time.Now()
	prev := start.Round(0) // relógio de parede: também conta o tempo suspenso
	for range time.Tick(15 * time.Second) {
		now := time.Now().Round(0)
		if now.Sub(prev) > time.Minute && lastPing.Load() > 0 {
			lastPing.Store(now.Unix()) // o computador voltou da suspensão: a janela ainda vai avisar
		}
		prev = now
		last := lastPing.Load()
		if last == 0 {
			if time.Since(start) > 10*time.Minute {
				os.Exit(0)
			}
			continue
		}
		if time.Since(time.Unix(last, 0)) > 4*time.Minute {
			fmt.Println("Janela fechada — encerrando.")
			os.Exit(0)
		}
	}
}

// openBrowser prefere abrir em "modo aplicativo" (janela própria, sem barra
// de endereços) no Edge/Chrome; se não encontrar, usa o navegador padrão.
func openBrowser(url string) {
	for _, b := range appBrowsers() {
		p := b
		if filepath.IsAbs(b) {
			if _, err := os.Stat(b); err != nil {
				continue
			}
		} else if lp, err := exec.LookPath(b); err == nil {
			p = lp
		} else {
			continue
		}
		if exec.Command(p, "--app="+url).Start() == nil {
			return
		}
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		fmt.Println("Abra no navegador:", url)
	}
}

func appBrowsers() []string {
	switch runtime.GOOS {
	case "windows":
		var list []string
		for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
			base := os.Getenv(env)
			if base == "" {
				continue
			}
			list = append(list,
				filepath.Join(base, `Microsoft\Edge\Application\msedge.exe`),
				filepath.Join(base, `Google\Chrome\Application\chrome.exe`),
			)
		}
		return list
	case "darwin":
		return []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		}
	default:
		return []string{"google-chrome", "chromium", "chromium-browser", "microsoft-edge"}
	}
}
