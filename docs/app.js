'use strict';
const CFG = 'biblioteca-cfg';
const $view = document.getElementById('view');
let books = [];
let db;

// ---------- datos ----------
const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function openDb() {
  const r = indexedDB.open('mi-biblioteca', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('books', { keyPath: 'id' });
  return req(r);
}
const store = (mode) => db.transaction('books', mode).objectStore('books');
const done = (s) => new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onabort = () => no(s.transaction.error); });
async function reload() { books = (await req(store('readonly').getAll())).sort((a, b) => a.title.localeCompare(b.title, 'es')); }
async function put(...items) { const s = store('readwrite'); const d = done(s); items.forEach((b) => s.put(b)); await d; await reload(); }
async function remove(id) { const s = store('readwrite'); const d = done(s); s.delete(id); await d; await reload(); }
const cfg = () => ({ key: '', model: 'claude-haiku-5-5', room: '', ...JSON.parse(localStorage.getItem(CFG) || '{}') });
const setCfg = (p) => localStorage.setItem(CFG, JSON.stringify({ ...cfg(), ...p }));

// ---------- utilidades ----------
// h(): crea nodos sin innerHTML, así ningún texto de un libro puede ejecutar código.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== false && x !== undefined));
  return el;
}
const show = (...nodes) => { $view.replaceChildren(...nodes.flat().filter(Boolean)); window.scrollTo(0, 0); };
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD local
const plain = (s) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const isbnOf = (s) => (s || '').replace(/[^0-9Xx]/g, '').toUpperCase();
const loanOf = (b) => (b.loans || []).find((l) => !l.returned);
const overdue = (l) => l && l.due && l.due < today();
const thumb = (b, big) => (b.cover ? h('img', { src: b.cover, alt: '', className: big ? 'thumb big' : 'thumb' }) : h('span', { className: big ? 'thumb big' : 'thumb' }));
const field = (label, el) => h('label', {}, label, el);
const input = (value = '', props = {}) => h('input', { value, ...props });

function resize(file, max, quality = 0.85) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('No se pudo abrir la foto')); };
    img.src = url;
  });
}

// ---------- lectura con IA ----------
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'author', 'isbn', 'language', 'review'],
  properties: {
    title: { type: 'string' }, author: { type: 'string' }, isbn: { type: 'string' },
    language: { type: 'string' }, review: { type: 'string' },
  },
};
const PROMPT = `Estas son fotos de un mismo libro (portada y, a veces, contraportada). Extrae sus datos.
- title y author: tal como aparecen impresos.
- isbn: solo el número impreso como ISBN. El código de barras puede ser otro número.
- language: idioma del libro.
- review: resumen de 2 a 4 frases, en el idioma del libro, hecho solo con el texto de la contraportada.
Usa únicamente lo que se ve en las fotos. Si un dato no aparece o no se lee, deja la cadena vacía. No completes con lo que sepas del libro.`;

async function callClaude(body) {
  const { key, model } = cfg();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model, max_tokens: 8000, output_config: { effort: 'low' }, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 401 ? 'La clave de API no es válida.' : data.error?.message || `Error ${res.status}`);
  return data;
}

async function readWithAI(photos) {
  const data = await callClaude({
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: [
      ...photos.map((p) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.split(',')[1] } })),
      { type: 'text', text: PROMPT },
    ] }],
  });
  if (data.stop_reason !== 'end_turn') throw new Error(`La IA no terminó la lectura (${data.stop_reason}).`);
  return JSON.parse(data.content.find((c) => c.type === 'text').text);
}

// ---------- búsqueda en internet ----------
async function fromOpenLibrary({ isbn, title, author }) {
  const n = isbnOf(isbn);
  if (!n && !title) return {};
  const q = n ? { isbn: n } : { title, author: author || '' };
  const get = async (u) => (await fetch(u)).json();
  const s = await get('https://openlibrary.org/search.json?' + new URLSearchParams({ ...q, fields: 'key,title,author_name', limit: '1' }));
  const doc = s.docs?.[0];
  if (!doc) return {};
  const w = await get(`https://openlibrary.org${doc.key}.json`).catch(() => ({}));
  const d = typeof w.description === 'string' ? w.description : w.description?.value;
  return { title: doc.title, author: (doc.author_name || []).join(', '), review: (d || '').split('\n\n')[0].slice(0, 600) };
}

async function fromWeb(b) {
  const known = JSON.stringify({ isbn: b.isbn || '', title: b.title || '', author: b.author || '', language: b.language || '' });
  const messages = [{ role: 'user', content: `Busca en internet este libro, primero por su ISBN y si no por título y autor: ${known}
Responde solo con un objeto JSON con las claves title, author, language, review y url.
review: resumen de 2 a 4 frases en el idioma del libro. url: la página donde lo confirmaste.
Usa solo lo que digan las páginas encontradas sobre este mismo libro. Si no lo confirmas, deja la cadena vacía.` }];
  for (let turn = 0; turn < 3; turn += 1) {
    const data = await callClaude({ messages, tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] });
    if (data.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: data.content }); continue; }
    if (data.stop_reason !== 'end_turn') break;
    const text = data.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
    const json = text.match(/\{[\s\S]*\}/);
    if (!json) break;
    const found = JSON.parse(json[0]);
    return Object.fromEntries(Object.entries(found).filter(([, v]) => typeof v === 'string'));
  }
  return {};
}

const missing = (b) => !b.title || !b.author || !b.review;
const webUrl = (u) => (/^https?:\/\//.test(u || '') ? u : '');

// Rellena solo los campos vacíos: primero Open Library (gratis), luego búsqueda web con Claude.
async function complete(book, say) {
  const b = { ...book };
  const problems = [];
  const fill = (found, source) => {
    for (const k of ['title', 'author', 'language', 'review']) {
      if (!b[k] && found[k]) {
        b[k] = found[k];
        if (k === 'review') { b.reviewSource = source; b.reviewUrl = webUrl(found.url); }
      }
    }
  };
  if (!b.title && !isbnOf(b.isbn)) return { book: b, problems };
  if (missing(b)) {
    say('Buscando en Open Library…');
    try { fill(await fromOpenLibrary(b), 'Open Library'); } catch { problems.push('Open Library no respondió.'); }
  }
  if (missing(b) && cfg().key) {
    say('Buscando en internet…');
    try { fill(await fromWeb(b), 'búsqueda en internet'); } catch (err) { problems.push(`Búsqueda en internet: ${err.message}`); }
  }
  return { book: b, problems };
}

// ---------- vistas ----------
const views = {};
function go(name, arg) {
  document.querySelectorAll('nav button').forEach((b) => b.toggleAttribute('aria-current', b.dataset.go === name));
  views[name](arg);
}

const filter = { q: '', room: '' };
const row = (b, extra) => h('button', { className: 'book', onclick: () => go('detail', b.id) }, thumb(b),
  h('span', {}, h('strong', {}, b.title), h('br'), h('span', { className: 'muted' }, [b.author, b.room].filter(Boolean).join(' · ')), extra));
const rooms = () => [...new Set(books.map((b) => b.room).filter(Boolean))].sort();

views.list = () => {
  const out = h('div');
  const draw = () => {
    const q = plain(filter.q);
    const found = books.filter((b) => (!filter.room || b.room === filter.room) && plain(`${b.title} ${b.author} ${b.isbn}`).includes(q));
    out.replaceChildren(h('p', { className: 'muted' }, `${found.length} de ${books.length} libros`),
      ...found.map((b) => row(b, loanOf(b) ? h('span', { className: 'muted' }, ` · prestado a ${loanOf(b).to}`) : null)));
  };
  const room = h('select', { onchange: (e) => { filter.room = e.target.value; draw(); } },
    h('option', { value: '' }, 'Todas las habitaciones'), rooms().map((r) => h('option', { value: r }, r)));
  room.value = filter.room;
  show(h('h1', {}, 'Mi biblioteca'),
    input(filter.q, { type: 'search', placeholder: 'Buscar título, autor o ISBN', oninput: (e) => { filter.q = e.target.value; draw(); } }),
    field('Habitación', room), out);
  draw();
};

function photoPicker(photos, key, label, onReady) {
  const img = h('img', { className: 'preview', hidden: true, alt: label });
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      photos[key] = await resize(f, 1400);
      if (key === 'front') photos.cover = await resize(f, 320, 0.75);
      img.src = photos[key]; img.hidden = false; onReady?.();
    } catch (err) { toast(err.message); }
  } });
  return h('div', {}, h('label', { className: 'btn' }, label, file), img);
}

views.add = () => {
  const photos = {};
  const room = input(cfg().room, { placeholder: 'Ej.: Sala', list: 'rooms' });
  const status = h('p', { className: 'muted' });
  const picker = (key, label) => photoPicker(photos, key, label, () => { read.disabled = false; });
  const next = (data) => {
    setCfg({ room: room.value.trim() });
    go('edit', { ...data, room: room.value.trim(), cover: photos.cover || '' });
  };
  const read = h('button', { className: 'primary', disabled: true, onclick: async () => {
    if (!cfg().key) { toast('Primero pega tu clave de API en Ajustes.'); return; }
    read.disabled = true; status.textContent = 'Leyendo las fotos…';
    try {
      const d = await readWithAI([photos.front, photos.back].filter(Boolean));
      d.reviewSource = d.review ? 'contraportada' : '';
      const { book, problems } = await complete(d, (t) => { status.textContent = t; });
      if (problems.length) alert(problems.join('\n'));
      if (read.isConnected) next(book);
    } catch (err) { status.textContent = err.message; read.disabled = false; }
  } }, 'Leer con IA');
  show(h('h1', {}, 'Agregar libro'), field('Habitación', room),
    h('datalist', { id: 'rooms' }, rooms().map((r) => h('option', { value: r }))),
    h('div', { className: 'row' }, picker('front', '📷 Portada'), picker('back', '📷 Contraportada')),
    read, status, h('button', { onclick: () => next({}) }, 'Ingresar a mano'));
};

views.edit = (b) => {
  const f = {
    title: input(b.title), author: input(b.author), isbn: input(b.isbn, { inputMode: 'numeric' }),
    language: input(b.language), room: input(b.room), review: h('textarea', { rows: 6, value: b.review || '' }),
  };
  const photos = {};
  const status = h('p', { className: 'muted' });
  const cover = h('div', {}, b.cover ? thumb(b, true) : null);
  const newCover = () => { if (photos.cover) { b = { ...b, cover: photos.cover }; cover.replaceChildren(thumb(b, true)); } };
  const reviewLabel = h('span', {}, b.reviewSource ? `Reseña (fuente: ${b.reviewSource})` : 'Reseña');
  let found = b.review || '';
  const fillBtn = h('button', { onclick: async () => {
    fillBtn.disabled = true;
    const say = (t) => { status.textContent = t; };
    try {
      let data = { ...b, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()])) };
      const shots = [photos.front, photos.back].filter(Boolean);
      if (shots.length) {
        if (!cfg().key) throw new Error('Primero pega tu clave de API en Ajustes.');
        say('Leyendo las fotos…');
        const d = await readWithAI(shots);
        for (const [k, v] of Object.entries(d)) if (!data[k] && v) { data[k] = v; if (k === 'review') data.reviewSource = 'contraportada'; }
      }
      const { book, problems } = await complete(data, say);
      for (const [k, el] of Object.entries(f)) el.value = book[k] || '';
      b = { ...b, reviewSource: book.reviewSource, reviewUrl: book.reviewUrl };
      found = book.review || '';
      reviewLabel.textContent = book.reviewSource ? `Reseña (fuente: ${book.reviewSource})` : 'Reseña';
      say(problems.join(' ') || 'Listo. Revisa y toca Guardar.');
    } catch (err) { say(err.message); }
    fillBtn.disabled = false;
  } }, 'Completar datos vacíos (IA e internet)');
  const save = async () => {
    const data = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()]));
    if (!data.title) { toast('Falta el título.'); return; }
    const dup = books.find((o) => o.id !== b.id && ((data.isbn && isbnOf(o.isbn) === isbnOf(data.isbn)) || (plain(o.title) === plain(data.title) && plain(o.author) === plain(data.author))));
    if (dup && !confirm(`Ya tienes “${dup.title}” (${dup.room || 'sin habitación'}). ¿Guardar otro ejemplar?`)) return;
    const book = { loans: [], added: today(), ...b, ...data, id: b.id || crypto.randomUUID(),
      reviewSource: data.review === found.trim() ? b.reviewSource || '' : '',
      reviewUrl: data.review === found.trim() ? b.reviewUrl || '' : '' };
    try { await put(book); } catch { toast('No se pudo guardar.'); return; }
    toast('Guardado'); go(b.id ? 'detail' : 'add', book.id);
  };
  show(h('h1', {}, b.id ? 'Editar libro' : 'Revisa antes de guardar'), cover,
    h('div', { className: 'row' }, photoPicker(photos, 'front', b.cover ? '📷 Cambiar portada' : '📷 Agregar portada', newCover), photoPicker(photos, 'back', '📷 Contraportada')),
    fillBtn, status,
    field('Título', f.title), field('Autor', f.author), field('ISBN', f.isbn), field('Idioma', f.language),
    field('Habitación', f.room), field(reviewLabel, f.review),
    h('button', { className: 'primary', onclick: save }, 'Guardar'),
    h('button', { onclick: () => go(b.id ? 'detail' : 'add', b.id) }, 'Cancelar'));
};

views.detail = (id) => {
  const b = books.find((x) => x.id === id);
  if (!b) return go('list');
  const loan = loanOf(b);
  const to = input('', { placeholder: 'Nombre' });
  const date = input(today(), { type: 'date' });
  const due = input('', { type: 'date' });
  const lending = loan
    ? [h('p', { className: overdue(loan) ? 'bad' : '' }, `Prestado a ${loan.to} el ${loan.date}` + (loan.due ? `, devolver el ${loan.due}` : '')),
      h('button', { className: 'primary', onclick: async () => { loan.returned = today(); await put(b); go('detail', id); } }, 'Marcar como devuelto')]
    : [field('A quién', to), h('div', { className: 'row' }, field('Fecha', date), field('Devolver (opcional)', due)),
      h('button', { className: 'primary', onclick: async () => {
        if (!to.value.trim()) { toast('Escribe a quién se lo prestas.'); return; }
        b.loans = [...(b.loans || []), { to: to.value.trim(), date: date.value || today(), due: due.value, returned: '' }];
        await put(b); go('detail', id);
      } }, 'Prestar')];
  const past = (b.loans || []).filter((l) => l.returned);
  show(h('button', { onclick: () => go('list') }, '‹ Volver'), thumb(b, true), h('h1', {}, b.title),
    h('p', {}, b.author),
    h('p', { className: 'muted' }, [b.room, b.language, b.isbn && `ISBN ${b.isbn}`].filter(Boolean).join(' · ')),
    b.review ? [h('p', {}, b.review), b.reviewSource ? h('p', { className: 'muted' }, `Fuente: ${b.reviewSource} `, webUrl(b.reviewUrl) ? h('a', { href: b.reviewUrl, target: '_blank', rel: 'noopener noreferrer' }, 'ver página') : null) : null] : null,
    h('h2', {}, 'Préstamo'), lending,
    past.length ? [h('h2', {}, 'Historial'), past.map((l) => h('p', { className: 'muted' }, `${l.to}: ${l.date} → ${l.returned}`))] : null,
    h('button', { onclick: () => go('edit', b) }, 'Editar'),
    h('button', { className: 'danger', onclick: async () => { if (confirm(`¿Eliminar “${b.title}”?`)) { await remove(id); go('list'); } } }, 'Eliminar'));
};

views.loans = () => {
  const out = books.filter(loanOf).sort((a, b) => (loanOf(a).due || '9999').localeCompare(loanOf(b).due || '9999'));
  show(h('h1', {}, 'Préstamos'), out.length ? out.map((b) => {
    const l = loanOf(b);
    return row(b, [h('br'), h('span', { className: overdue(l) ? 'bad' : 'muted' }, `${l.to}, desde ${l.date}${overdue(l) ? ' · ATRASADO' : ''}`)]);
  }) : h('p', { className: 'muted' }, 'No tienes libros prestados.'));
};

async function backup() {
  const file = new File([JSON.stringify({ app: 'mi-biblioteca', books })], `biblioteca-${today()}.json`, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }).catch(() => {}); return; }
  const a = h('a', { href: URL.createObjectURL(file), download: file.name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function restore(file) {
  try {
    const data = JSON.parse(await file.text());
    const ok = data.app === 'mi-biblioteca' && Array.isArray(data.books) && data.books.every((b) => typeof b.id === 'string' && typeof b.title === 'string');
    if (!ok) throw new Error();
    await put(...data.books); toast(`${data.books.length} libros importados`); go('settings');
  } catch { toast('Ese archivo no es un respaldo válido.'); }
}

views.settings = () => {
  const c = cfg();
  const key = input(c.key, { type: 'password', autocomplete: 'off', placeholder: 'sk-ant-…', onchange: (e) => { setCfg({ key: e.target.value.trim() }); toast('Clave guardada'); } });
  const model = h('select', { onchange: (e) => setCfg({ model: e.target.value }) },
    h('option', { value: 'claude-haiku-5-5' }, 'Haiku 5.5 (más barato)'),
    h('option', { value: 'claude-sonnet-5-6' }, 'Sonnet 5.6 (si Haiku falla)'));
  model.value = c.model;
  show(h('h1', {}, 'Ajustes'), field('Clave de API de Anthropic', key),
    h('p', { className: 'muted' }, 'Se guarda solo en este teléfono y no entra en el respaldo.'),
    field('Modelo', model),
    h('h2', {}, 'Respaldo'), h('p', { className: 'muted' }, `${books.length} libros guardados.`),
    h('button', { onclick: backup }, 'Exportar respaldo'),
    h('label', { className: 'btn' }, 'Importar respaldo', h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: (e) => e.target.files[0] && restore(e.target.files[0]) })));
};

document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
(async () => {
  db = await openDb();
  await reload();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  go('list');
})();
