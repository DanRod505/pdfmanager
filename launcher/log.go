package main

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

// Registro em memória das últimas mensagens, usado no relato de problemas.
var (
	logMu  sync.Mutex
	logBuf []string
)

func logf(format string, args ...any) {
	line := fmt.Sprintf(format, args...)
	// não expõe o nome do usuário do computador
	if h, err := os.UserHomeDir(); err == nil && len(h) > 3 {
		line = strings.ReplaceAll(line, h, "~")
	}
	line = time.Now().Format("02/01 15:04:05 ") + line
	fmt.Println(line)
	logMu.Lock()
	defer logMu.Unlock()
	logBuf = append(logBuf, line)
	if len(logBuf) > 40 {
		logBuf = logBuf[len(logBuf)-40:]
	}
}

func logLines() []string {
	logMu.Lock()
	defer logMu.Unlock()
	return append([]string{}, logBuf...)
}
