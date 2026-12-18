// Instalação como aplicativo (PWA) e funcionamento offline.
import { toast } from './state.svelte';

export const pwa = $state({ canInstall: false, installed: false });
let deferred: any = null;

const isDesktopExe = () => !!sessionStorage.getItem('pdfm-desktop');

export function initPwa() {
  pwa.installed = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;

  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    pwa.canInstall = !isDesktopExe();
  });
  addEventListener('appinstalled', () => {
    deferred = null;
    pwa.canInstall = false;
    pwa.installed = true;
    toast('Aplicativo instalado! Procure “PDF Manager” no menu Iniciar.', 'success', 6000);
  });

  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  if (isDesktopExe()) {
    // no executável local os arquivos já estão no computador
    navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister()));
    return;
  }
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        sw?.addEventListener('statechange', () => {
          if (sw.state === 'installed' && navigator.serviceWorker.controller)
            toast('Nova versão baixada — será usada na próxima vez que abrir o aplicativo.', 'info', 7000);
        });
      });
    })
    .catch(() => {});
}

export async function install() {
  if (!deferred) return;
  deferred.prompt();
  const { outcome } = await deferred.userChoice;
  if (outcome === 'accepted') pwa.canInstall = false;
  deferred = null;
}
