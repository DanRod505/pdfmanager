//go:build !windows

package main

import "runtime"

const canSelfInstall = false

func osVersion() string { return runtime.GOOS + " " + runtime.GOARCH }

func createShortcuts(string) error { return nil }
