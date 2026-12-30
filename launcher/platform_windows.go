package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"

	"github.com/go-ole/go-ole"
	"golang.org/x/sys/windows"
)

const canSelfInstall = true

func osVersion() string {
	v := windows.RtlGetVersion()
	return fmt.Sprintf("Windows %d.%d (compilação %d)", v.MajorVersion, v.MinorVersion, v.BuildNumber)
}

var (
	clsidShellLink  = ole.NewGUID("{00021401-0000-0000-C000-000000000046}")
	iidShellLinkW   = ole.NewGUID("{000214F9-0000-0000-C000-000000000046}")
	iidIPersistFile = ole.NewGUID("{0000010B-0000-0000-C000-000000000046}")
)

// Posições dos métodos nas interfaces IShellLinkW e IPersistFile.
const (
	linkSetDescription = 7
	linkSetWorkingDir  = 9
	linkSetIcon        = 17
	linkSetPath        = 20
	fileSave           = 6
)

// createShortcuts cria os atalhos na Área de Trabalho e no menu Iniciar. Usa a
// interface nativa: o Windows Script Host costuma ser bloqueado em empresas.
func createShortcuts(target string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := ole.CoInitializeEx(0, ole.COINIT_APARTMENTTHREADED); err != nil {
		if oe, ok := err.(*ole.OleError); !ok || oe.Code() != 1 { // 1 = já iniciado
			return fmt.Errorf("COM: %w", err)
		}
	}
	defer ole.CoUninitialize()

	var first error
	for _, id := range []*windows.KNOWNFOLDERID{windows.FOLDERID_Desktop, windows.FOLDERID_Programs} {
		dir, err := windows.KnownFolderPath(id, windows.KF_FLAG_CREATE)
		if err == nil {
			err = shortcut(filepath.Join(dir, appName+".lnk"), target)
		}
		if err != nil && first == nil {
			first = err
		}
	}
	return first
}

func shortcut(file, target string) error {
	link, err := ole.CreateInstance(clsidShellLink, iidShellLinkW)
	if err != nil {
		return fmt.Errorf("criar atalho: %w", err)
	}
	defer link.Release()
	for _, p := range []struct {
		method int
		text   string
	}{
		{linkSetPath, target}, {linkSetWorkingDir, filepath.Dir(target)},
		{linkSetDescription, "Abrir e atualizar os programas"}, {linkSetIcon, target},
	} {
		if err := comCall(link, p.method, p.text); err != nil {
			return fmt.Errorf("atalho, campo %d: %w", p.method, err)
		}
	}
	pf, err := link.QueryInterface(iidIPersistFile)
	if err != nil {
		return fmt.Errorf("gravar atalho: %w", err)
	}
	defer pf.Release()
	if err := comCall(&pf.IUnknown, fileSave, file, 1); err != nil {
		return fmt.Errorf("gravar atalho: %w", err)
	}
	_, err = os.Stat(file)
	return err
}

// comCall chama o método na posição n da interface com um texto e números.
func comCall(obj *ole.IUnknown, n int, text string, extra ...uintptr) error {
	s, err := windows.UTF16PtrFromString(text)
	if err != nil {
		return err
	}
	vtbl := *(**[32]uintptr)(unsafe.Pointer(obj))
	args := append([]uintptr{uintptr(unsafe.Pointer(obj)), uintptr(unsafe.Pointer(s))}, extra...)
	if n == linkSetIcon {
		args = append(args, 0) // primeiro ícone do executável
	}
	hr, _, _ := syscall.SyscallN(vtbl[n], args...)
	runtime.KeepAlive(s)
	if int32(hr) < 0 {
		return ole.NewError(hr)
	}
	return nil
}
