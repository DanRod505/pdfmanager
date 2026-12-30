// Interface da Central. Conversa só com o servidor local (mesmo endereço).
const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search).get('t');
if (q) {
  sessionStorage.setItem('t', q);
  history.replaceState(null, '', '/');
}
const token = sessionStorage.getItem('t') || '';

let state = null;
let lost = 0;
let restarting = false;
const localErr = {}; // erros de abrir/remover, por programa
const openedAt = {};

async function call(op, id) {
  const r = await fetch(`/api/${op}${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method: 'POST', headers: { 'X-Token': token } });
  const body = r.status === 204 ? null : await r.json();
  if (!r.ok) throw new Error(body?.error || 'Algo deu errado. Tente de novo.');
  return body;
}

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k != null));
  return e;
}

const mb = (n) => `${(n / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} MB`;

async function act(op, app) {
  delete localErr[app.id];
  if (op === 'open') openedAt[app.id] = Date.now();
  try {
    state = await call(op, app.id);
  } catch (e) {
    localErr[app.id] = e.message;
    delete openedAt[app.id];
  }
  render();
  if (op === 'install') tick();
}

function askRemove(app) {
  const d = $('#confirm');
  d.querySelector('h2').textContent = `Remover ${app.name}?`;
  d.returnValue = 'no';
  d.onclose = () => d.returnValue === 'yes' && act('remove', app);
  d.showModal();
}

function card(a) {
  const btn = (label, cls, op) => el('button', { className: `btn ${cls}`, textContent: label, disabled: a.busy, onclick: () => act(op, a) });
  const acts = el('div', { className: 'acts' });
  if (!a.busy) {
    if (!a.installed) acts.append(btn('Instalar', 'primary', 'install'));
    else {
      const opening = Date.now() - (openedAt[a.id] || 0) < 2500;
      const open = btn(opening ? 'Abrindo…' : 'Abrir', a.update ? '' : 'primary', 'open');
      open.disabled = opening;
      if (a.update) acts.append(btn('Atualizar', 'primary', 'install'));
      acts.append(open);
      const rm = el('button', { className: 'icon-btn', title: 'Remover', onclick: () => askRemove(a) });
      rm.setAttribute('aria-label', `Remover ${a.name}`);
      rm.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
      acts.append(rm);
    }
  }
  const meta = el('p', { className: 'meta' });
  if (a.update) meta.append(el('span', { className: 'new', textContent: `Versão ${a.latest} disponível` }), ` · você tem a ${a.installed}`);
  else if (a.installed) meta.append(`Versão ${a.installed} · instalado`);
  else meta.append(`Versão ${a.latest}${a.size ? ` · ${mb(a.size)}` : ''}`);

  const icon = el('span', { className: 'ico' });
  if (/^data:image\/(svg\+xml|png)[;,]/.test(a.icon)) icon.append(el('img', { src: a.icon, alt: '' }));

  const c = el('article', { className: 'app raised' }, icon,
    el('div', {}, el('h2', { textContent: a.name }), el('p', { className: 'desc', textContent: a.description }), meta), acts);
  c.dataset.id = a.id;

  if (a.busy) {
    const p = Math.round(a.progress * 100);
    const bar = el('div', { className: 'bar' }, el('i'));
    bar.firstChild.style.width = `${p}%`;
    c.append(el('div', { className: 'wide meta' }, p < 100 ? `Baixando… ${p}%` : 'Instalando…', bar));
  }
  const err = localErr[a.id] || a.error;
  if (err) c.append(el('p', { className: 'wide err' }, `${err} `, el('button', { className: 'link', textContent: 'Relatar problema', onclick: () => openReport(a) })));
  if (a.notes?.length && !a.busy) {
    const d = el('details', { className: 'wide', open: a.update || openNotes.has(a.id) },
      el('summary', { textContent: `Novidades da versão ${a.latest}` }), el('ul', {}, ...a.notes.map((n) => el('li', { textContent: n }))));
    d.ontoggle = () => (d.open ? openNotes.add(a.id) : openNotes.delete(a.id));
    c.append(d);
  }
  return c;
}
const openNotes = new Set();

let drawn = '';
function render() {
  if (!state) return;
  const updates = state.apps.filter((a) => a.update).length;
  const dot = $('#dot');
  let text;
  if (state.checking) { text = 'Procurando atualizações…'; dot.className = ''; }
  else if (!state.online) {
    text = state.apps.some((a) => a.installed) ? 'Sem conexão. Os programas instalados continuam funcionando.' : 'Sem conexão com a internet.';
    dot.className = 'off';
  } else if (updates) { text = updates > 1 ? `${updates} atualizações disponíveis` : '1 atualização disponível'; dot.className = 'new'; }
  else { text = 'Tudo em dia'; dot.className = 'ok'; }
  if ($('#status').textContent !== text) $('#status').textContent = text;
  $('#refresh').disabled = state.checking;
  $('#self').hidden = !state.selfUpdated;
  $('#self span').textContent = `A Central foi atualizada para a versão ${state.selfUpdated}.`;
  $('#ver').textContent = `Central ${state.version}`;

  // só redesenha se algo mudou, para não atrapalhar cliques e foco
  const key = JSON.stringify([state.apps, localErr, Object.keys(openedAt).filter((k) => Date.now() - openedAt[k] < 2500)]);
  if (key === drawn) return;
  drawn = key;
  const box = $('#apps');
  const focus = document.activeElement?.closest?.('.app')?.dataset.id;
  if (state.apps.length) box.replaceChildren(...state.apps.map(card));
  else box.replaceChildren(el('div', { className: 'empty raised' }, state.checking ? 'Carregando a lista de programas…' : 'Não foi possível carregar a lista de programas. Verifique a internet e clique em “Verificar agora”.'));
  if (focus) box.querySelector(`[data-id="${focus}"] .btn:not(:disabled)`)?.focus({ preventScroll: true });
}

let timer;
async function tick() {
  clearTimeout(timer);
  try {
    state = await call('state');
    if (restarting) return location.reload();
    lost = 0;
    render();
  } catch {
    if (++lost > 4 && !restarting) {
      $('#status').textContent = 'A Central foi encerrada. Feche esta janela e abra de novo pelo atalho.';
      $('#dot').className = 'off';
      drawn = '';
      $('#apps').replaceChildren();
    }
  }
  const busy = !state || state.checking || state.apps.some((a) => a.busy) || Object.values(openedAt).some((t) => Date.now() - t < 3000);
  timer = setTimeout(tick, restarting ? 500 : busy ? 350 : 5000);
}

$('#refresh').onclick = async () => {
  state = { ...state, checking: true };
  render();
  try { state = await call('refresh'); } catch {}
  render();
  tick();
};
$('#self button').onclick = async (e) => {
  e.target.disabled = true;
  e.target.textContent = 'Reabrindo…';
  try {
    await call('restart');
    setTimeout(() => { restarting = true; tick(); }, 900);
  } catch (x) {
    $('#self span').textContent = x.message;
  }
};

const sun = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></svg>';
const moon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/></svg>';
function theme(t) {
  document.documentElement.dataset.theme = t;
  $('#theme').innerHTML = t === 'dark' ? sun : moon;
}
theme(localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#theme').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', t);
  theme(t);
};

// ---------------------------------------------------------------- relato de problemas
const jsErrors = [];
addEventListener('error', (e) => jsErrors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => jsErrors.push(String(e.reason?.message || e.reason)));

let tech = '';
async function openReport(app) {
  let r = { system: '?', log: [] };
  try { r = await call('report'); } catch {}
  tech = [
    `Central de Programas ${state?.version ?? '?'}`,
    `Data: ${new Date().toLocaleString('pt-BR')}`,
    `Sistema: ${r.system}`,
    `Navegador: ${navigator.userAgent}`,
    `Internet: ${state?.online ? 'sim' : 'não'}`,
    ...(state?.apps ?? []).map((a) => `${a.name}: ${a.installed || 'não instalado'} (última: ${a.latest})${a.error || localErr[a.id] ? ` · erro: ${localErr[a.id] || a.error}` : ''}`),
    ...(jsErrors.length ? ['Erros da janela:', ...jsErrors.slice(-5)] : []),
    'Registro:', ...r.log.slice(-15),
  ].join('\n');
  $('#report-data').textContent = tech;
  $('#report-msg').textContent = '';
  if (app && !$('#report-text').value) $('#report-text').value = `Problema com ${app.name}: `;
  const s = state?.support ?? {};
  $('#report-send').textContent = { whatsapp: 'Enviar pelo WhatsApp', email: 'Enviar por e-mail', link: 'Copiar e abrir a página' }[s.type] || 'Copiar relato';
  $('#report').showModal();
  $('#report-text').focus();
}
const fullReport = () => `RELATO DE PROBLEMA\n\n${$('#report-text').value.trim() || '(sem descrição)'}\n\n--- Dados técnicos ---\n${tech}`;
$('#report-open').onclick = () => openReport();
$('#report-close').onclick = () => $('#report').close();
$('#report-save').onclick = () => {
  const a = el('a', { href: URL.createObjectURL(new Blob([fullReport()], { type: 'text/plain;charset=utf-8' })), download: 'relato-central.txt' });
  a.click();
  $('#report-msg').textContent = 'Relato salvo na pasta Downloads. Envie o arquivo para quem cuida dos programas.';
};
$('#report-send').onclick = async () => {
  const text = fullReport();
  const s = state?.support ?? {};
  let copied = true;
  try { await navigator.clipboard.writeText(text); } catch { copied = false; }
  const short = encodeURIComponent(text.slice(0, 1500));
  if (s.type === 'whatsapp') open(`https://wa.me/${s.value.replace(/\D/g, '')}?text=${short}`, '_blank', 'noopener');
  else if (s.type === 'email') location.href = `mailto:${s.value}?subject=${encodeURIComponent('Problema na Central de Programas')}&body=${short}`;
  else if (s.type === 'link' && /^https:/.test(s.value)) open(s.value, '_blank', 'noopener');
  $('#report-msg').textContent = !copied ? 'Não foi possível copiar. Use “Salvar em arquivo”.'
    : s.type ? 'Relato copiado também, caso precise colar.' : 'Relato copiado. Cole na conversa com quem cuida dos programas.';
};

// mantém uma conexão aberta para a Central saber que a janela existe
async function hold() {
  for (;;) {
    try {
      const r = await fetch('/api/hold', { method: 'POST', headers: { 'X-Token': token } });
      if (!r.ok) return;
      await r.text();
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
}
hold();
document.addEventListener('visibilitychange', () => !document.hidden && tick());
tick();
