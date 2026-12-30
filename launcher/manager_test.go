package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"1.10.0", "1.9.9", true}, {"1.2", "1.2.0", false}, {"1.2.1", "1.2", true}, {"1.0.0", "2.0.0", false}, {"1.0", "1.0", false}} {
		if newer(c.a, c.b) != c.want {
			t.Errorf("newer(%s, %s) != %v", c.a, c.b, c.want)
		}
	}
}

func TestUnzipRecusaCaminhoExterno(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "x.zip")
	f, _ := os.Create(src)
	z := zip.NewWriter(f)
	w, _ := z.Create("../fora.txt")
	_, _ = w.Write([]byte("x"))
	z.Close()
	f.Close()
	if unzip(src, filepath.Join(dir, "dst")) == nil {
		t.Fatal("deveria recusar")
	}
	if _, err := os.Stat(filepath.Join(dir, "fora.txt")); err == nil {
		t.Fatal("escreveu fora da pasta")
	}
}

func TestReplaceExe(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "a"), filepath.Join(dir, "b.exe")
	_ = os.WriteFile(a, []byte("novo"), 0o644)
	_ = os.WriteFile(b, []byte("velho"), 0o644)
	if err := replaceExe(a, b); err != nil {
		t.Fatal(err)
	}
	if c, _ := os.ReadFile(b); string(c) != "novo" {
		t.Fatalf("conteúdo %q", c)
	}
}

func TestPkgValid(t *testing.T) {
	ok := pkg{Version: "1.0", SHA256: "0000000000000000000000000000000000000000000000000000000000000000", URL: "https://x/y.exe", Exe: "y.exe"}
	if !ok.valid() {
		t.Fatal("deveria aceitar")
	}
	for _, f := range []func(*pkg){
		func(p *pkg) { p.URL = "http://x/y.exe" }, func(p *pkg) { p.Exe = "../y.exe" },
		func(p *pkg) { p.Version = "../1" }, func(p *pkg) { p.SHA256 = "" },
	} {
		bad := ok
		f(&bad)
		if bad.valid() {
			t.Errorf("deveria recusar %+v", bad)
		}
	}
}
