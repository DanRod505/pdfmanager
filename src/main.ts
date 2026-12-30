import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { initPwa } from './lib/pwa.svelte';
import { logError } from './lib/report.svelte';

addEventListener('error', (e) => logError('janela', e.error ?? e.message));
addEventListener('unhandledrejection', (e) => logError('janela', e.reason));

const app = mount(App, { target: document.getElementById('app')! });

// Quando aberto pelo executável local, avisa que a janela continua aberta
// (o servidor local encerra sozinho algum tempo depois que a aba é fechada).
if (new URLSearchParams(location.search).has('desktop')) sessionStorage.setItem('pdfm-desktop', '1');
if (sessionStorage.getItem('pdfm-desktop')) {
  const ping = () => fetch('./__alive', { method: 'POST', keepalive: true }).catch(() => {});
  ping();
  setInterval(ping, 20_000);
}

initPwa();

export default app;
