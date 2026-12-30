package main

import (
	"fmt"
	"path/filepath"

	"github.com/go-ole/go-ole"
	"github.com/go-ole/go-ole/oleutil"
	"golang.org/x/sys/windows"
)

const canSelfInstall = true

func osVersion() string {
	v := windows.RtlGetVersion()
	return fmt.Sprintf("Windows %d.%d (compilação %d)", v.MajorVersion, v.MinorVersion, v.BuildNumber)
}

// createShortcuts cria os atalhos na Área de Trabalho e no menu Iniciar.
func createShortcuts(target string) error {
	if err := ole.CoInitialize(0); err != nil {
		return err
	}
	defer ole.CoUninitialize()
	unk, err := oleutil.CreateObject("WScript.Shell")
	if err != nil {
		return err
	}
	defer unk.Release()
	sh, err := unk.QueryInterface(ole.IID_IDispatch)
	if err != nil {
		return err
	}
	defer sh.Release()
	fv, err := oleutil.GetProperty(sh, "SpecialFolders")
	if err != nil {
		return err
	}
	folders := fv.ToIDispatch()
	defer folders.Release()

	var first error
	for _, place := range []string{"Desktop", "Programs"} {
		if err := shortcut(sh, folders, place, target); err != nil && first == nil {
			first = err
		}
	}
	return first
}

func shortcut(sh, folders *ole.IDispatch, place, target string) error {
	dir, err := oleutil.CallMethod(folders, "Item", place)
	if err != nil {
		return err
	}
	lv, err := oleutil.CallMethod(sh, "CreateShortcut", filepath.Join(dir.ToString(), appName+".lnk"))
	if err != nil {
		return err
	}
	lnk := lv.ToIDispatch()
	defer lnk.Release()
	for _, p := range [][2]string{
		{"TargetPath", target}, {"WorkingDirectory", filepath.Dir(target)},
		{"Description", "Abrir e atualizar os programas"}, {"IconLocation", target + ",0"},
	} {
		if _, err := oleutil.PutProperty(lnk, p[0], p[1]); err != nil {
			return err
		}
	}
	_, err = oleutil.CallMethod(lnk, "Save")
	return err
}
