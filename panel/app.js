// Panel de Aniken. La página no decide nada: cada función del servidor
// (`supabase/panel.sql`) comprueba la cuenta y el segundo paso.
'use strict';

const API = 'https://hkbirbusbjfjkadheomg.supabase.co';
// Clave pública: por sí sola no da acceso a nada.
const KEY = 'sb_publishable_9T66mFIsJbEl4JBg7CQ1Bw_jteOQ-kg';

const app = document.getElementById('app');
// Solo en memoria: otra página de este mismo dominio no puede leerla.
let session = null;

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

async function call(path, { body, token, method = 'POST' } = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      method,
      headers: {
        apikey: KEY,
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw Object.assign(new Error('No hay conexión con el servidor. Inténtalo otra vez.'), { status: 0 });
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  throw Object.assign(
    new Error(data?.message || data?.msg || data?.error_description || 'Error ' + response.status),
    { status: response.status, code: data?.error_code || data?.code });
}

function keep(data) {
  session = {
    token: data.access_token,
    refresh: data.refresh_token,
    until: Date.now() + (data.expires_in - 60) * 1000,
  };
}

let renewing = null;
async function rpc(name, body = {}) {
  if (!session) throw new Error('Sesión cerrada.');
  if (Date.now() > session.until) {
    renewing ??= call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh } })
      .then(keep).finally(() => { renewing = null; });
    try {
      await renewing;
    } catch (e) {
      if (e.status) leave('La sesión ha caducado. Vuelve a entrar.');
      throw e;
    }
  }
  try {
    return await call('/rest/v1/rpc/' + name, { body, token: session.token });
  } catch (e) {
    if (e.status === 401 || e.status === 403) leave('La sesión ha caducado. Vuelve a entrar.');
    throw e;
  }
}

function leave(message) {
  const old = session;
  session = null;
  document.querySelector('dialog')?.remove();
  if (old) call('/auth/v1/logout?scope=local', { token: old.token }).catch(() => {});
  login(message);
}

// ---------------------------------------------------------------------------
// Piezas
// ---------------------------------------------------------------------------

// El texto entra siempre como texto, nunca como HTML: los nombres y los
// títulos los escriben los usuarios.
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

function table(kind, heads, rows) {
  return h('div', { class: 'scroll' }, h('table', { class: kind },
    h('thead', null, h('tr', null, heads.map((x) =>
      h('th', { scope: 'col', class: x === 'Títulos' && 'num' }, x)))),
    h('tbody', null, rows.map((cells) => h('tr', null, cells.map((c) =>
      c instanceof HTMLTableCellElement ? c : h('td', null, c ?? '–')))))));
}

let toastTimer;
function toast(text) {
  const box = document.getElementById('toast');
  box.replaceChildren(h('span', null, text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.replaceChildren(), 3500);
}

const ZONE = 'Europe/Madrid';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE });
const clock = new Intl.DateTimeFormat('es', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });

// `key` es un día "2026-12-27".
function day(key) {
  const now = dayKey.format(new Date());
  if (key === now) return 'Hoy';
  if (Date.parse(now) - Date.parse(key) === 864e5) return 'Ayer';
  return new Intl.DateTimeFormat('es', {
    timeZone: 'UTC', day: 'numeric', month: 'short',
    ...(key.slice(0, 4) !== now.slice(0, 4) && { year: 'numeric' }),
  }).format(new Date(key + 'T00:00:00Z'));
}
const time = (iso) => clock.format(new Date(iso));
const when = (iso) => iso ? day(dayKey.format(new Date(iso))) + ', ' + time(iso) : 'Nunca';
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

function lasted(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + ' min';
  return Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '');
}

const ACCESS = { aprobado: 'Con acceso', pendiente: 'Pendiente', bloqueado: 'Bloqueada', 'sin entrar': 'Sin entrar' };
const access = (a) => h('span', { class: a === 'sin entrar' ? 'sin' : a }, ACCESS[a] || a);
// Con acceso, pero sin poder abrir la app en alguno de sus dispositivos.
const stuck = (u) => u.acceso !== 'bloqueado' && u.bloqueos?.length > 0;
const stuckNote = (u) => stuck(u) && h('div', { class: 'bloqueado small' }, 'Dispositivo bloqueado');
const KIND = { anime: 'Anime', manga: 'Manga', pelicula: 'Película', serie: 'Serie' };

// Por dónde iba: «Episodio 12, minuto 14 de 24».
function progress(v) {
  const parts = [];
  if (v.episodio != null && v.tipo !== 'pelicula') parts.push('Episodio ' + v.episodio);
  if (v.segundo != null && v.duracion > 0) {
    parts.push('minuto ' + Math.floor(v.segundo / 60) + ' de ' + Math.round(v.duracion / 60));
  }
  if (!parts.length && v.avance != null) {
    parts.push(v.tipo === 'manga' ? plural(v.avance, 'capítulo leído', 'capítulos leídos')
      : v.tipo === 'pelicula' ? 'marcada como vista'
      : plural(v.avance, 'episodio marcado', 'episodios marcados'));
  }
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const seen = (v) => v.momento ? when(v.momento) : day(v.dia);

// Barras con un día elegido. `points`: { key, value, text }.
function chart(points, chosen, pick) {
  const top = Math.max(1, ...points.map((p) => p.value));
  const svg = (p) => {
    const NS = 'http://www.w3.org/2000/svg';
    const box = document.createElementNS(NS, 'svg');
    box.setAttribute('viewBox', '0 0 10 100');
    box.setAttribute('preserveAspectRatio', 'none');
    box.setAttribute('aria-hidden', 'true');
    const bar = document.createElementNS(NS, 'rect');
    const tall = p.value / top * 96;
    for (const [k, v] of Object.entries({ x: 0, y: 100 - tall, width: 10, height: tall })) bar.setAttribute(k, v);
    box.append(bar);
    return box;
  };
  return [
    h('div', { class: 'chart' }, points.map((p) => h('button', {
      type: 'button', title: p.text, 'aria-label': p.text,
      'aria-pressed': String(p.key === chosen), onclick: () => pick(p.key),
    }, svg(p)))),
    h('div', { class: 'ends muted small' }, h('span', null, day(points[0].key)), h('span', null, day(points.at(-1).key))),
  ];
}

function lastDays(count, today) {
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(today) - (count - 1 - i) * 864e5).toISOString().slice(0, 10));
}

// ---------------------------------------------------------------------------
// Entrar
// ---------------------------------------------------------------------------

function form(title, fields, button, submit, message) {
  const error = h('p', { class: 'error', role: 'alert' }, message || '');
  const send = h('button', { class: 'main', type: 'submit' }, button);
  const box = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      send.disabled = true;
      error.textContent = '';
      try {
        await submit();
      } catch (x) {
        error.textContent = x.message;
      }
      send.disabled = false;
    },
  }, h('div', { class: 'brand' }, 'Aniken'), h('h1', null, title), fields, error, send);
  app.replaceChildren(h('div', { class: 'login' }, box));
  box.querySelector('input')?.focus();
}

function login(message) {
  const email = h('input', { class: 'field', type: 'email', autocomplete: 'username', required: true });
  const password = h('input', { class: 'field', type: 'password', autocomplete: 'current-password', required: true });
  form('Entrar en el panel', [h('label', null, 'Correo', email), h('label', null, 'Contraseña', password)],
    'Continuar', async () => {
      let data;
      try {
        data = await call('/auth/v1/token?grant_type=password', { body: { email: email.value.trim(), password: password.value } });
      } catch (e) {
        if (e.code === 'invalid_credentials') throw new Error('El correo o la contraseña no son correctos.');
        throw e;
      }
      const token = data.access_token;
      if (!await call('/rest/v1/rpc/panel_es_admin', { body: {}, token })) {
        call('/auth/v1/logout?scope=local', { token }).catch(() => {});
        throw new Error('Esta cuenta no tiene acceso al panel.');
      }
      const factor = data.user?.factors?.find((f) => f.factor_type === 'totp' && f.status === 'verified');
      if (factor) return code(token, factor.id);
      // Primera vez: enlazar la app de códigos.
      const made = await call('/auth/v1/factors', {
        token, body: { factor_type: 'totp', friendly_name: 'Panel ' + Date.now() },
      });
      code(token, made.id, made.totp);
    }, message);
}

function code(token, factor, setup) {
  const input = h('input', {
    class: 'field code', inputmode: 'numeric', autocomplete: 'one-time-code',
    pattern: '[0-9]{6}', maxlength: 6, required: true, title: '6 dígitos',
  });
  const base = '/auth/v1/factors/' + factor;
  form(setup ? 'Enlaza tu móvil' : 'Código de tu móvil', [
    setup && h('p', { class: 'muted' }, 'Escanea esto con Google Authenticator u otra app de códigos. Solo se hace una vez.'),
    setup && h('img', { class: 'qr', alt: 'Código QR para la app de códigos', src: 'data:image/svg+xml;utf-8,' + encodeURIComponent(setup.qr_code) }),
    setup && h('p', { class: 'muted small break' }, 'Si no puedes escanearlo, escribe esta clave: ', h('span', { class: 'secret' }, setup.secret)),
    h('label', null, 'Los 6 dígitos de tu app de códigos', input),
  ], 'Entrar', async () => {
    try {
      const challenge = await call(base + '/challenge', { token, body: {} });
      keep(await call(base + '/verify', { token, body: { challenge_id: challenge.id, code: input.value } }));
    } catch (e) {
      input.select();
      if (e.code === 'mfa_verification_failed') throw new Error('Ese código no es correcto o ha caducado.');
      throw e;
    }
    route();
  });
}

// ---------------------------------------------------------------------------
// Pantallas
// ---------------------------------------------------------------------------

const filters = { q: '', access: '' };
let turn = 0;

async function route() {
  if (!session) return login();
  const [, view = 'cuentas', id] = location.hash.split('/');
  const mine = ++turn;
  const content = h('main', null, h('p', { class: 'muted' }, 'Cargando…'));
  const tab = view === 'cuenta' ? 'cuentas' : view;
  app.replaceChildren(
    h('header', null, h('div', null, h('div', { class: 'brand' }, 'Aniken'),
      h('nav', { 'aria-label': 'Secciones' }, [['cuentas', 'Cuentas'], ['actividad', 'Actividad'], ['errores', 'Errores']]
        .map(([key, label]) => h('a', { href: '#/' + key, 'aria-current': tab === key && 'page' }, label))),
      h('button', { class: 'link', type: 'button', onclick: () => leave() }, 'Salir'))),
    content);
  try {
    const draw = view === 'cuenta' ? await account(id)
      : view === 'actividad' ? await activity()
      : view === 'errores' ? await failures() : await accounts();
    if (mine === turn && session) content.replaceChildren(...draw.flat().filter(Boolean));
  } catch (e) {
    if (mine !== turn || !session) return;
    content.replaceChildren(h('section', null, h('p', { class: 'error' }, e.message),
      h('div', null, h('button', { class: 'quiet', type: 'button', onclick: route }, 'Reintentar'))));
  }
}

async function change(row, action, done) {
  const result = await rpc('panel_acceso', { p_user: row.id, p_accion: action });
  toast(done);
  await route();
  return result;
}

function approve(row) {
  const button = h('button', { class: 'main', type: 'button' }, stuck(row) ? 'Dar acceso y desbloquear' : 'Dar acceso');
  button.addEventListener('click', () => {
    button.disabled = true;
    change(row, stuck(row) ? 'desbloquear' : 'aprobar', row.nombre + ' ya tiene acceso').catch((e) => { button.disabled = false; toast(e.message); });
  });
  return button;
}

function unblock(row) {
  const button = h('button', { class: 'main', type: 'button' }, 'Desbloquear');
  button.addEventListener('click', () => {
    button.disabled = true;
    change(row, 'desbloquear', row.nombre + ' vuelve a tener acceso').catch((e) => { button.disabled = false; toast(e.message); });
  });
  return button;
}

const refuse = (row, verb) =>
  h('button', { class: 'quiet', type: 'button', onclick: () => confirmBlock(row, verb) }, verb);

async function confirmBlock(row, verb) {
  let shared;
  try {
    shared = (await rpc('panel_cuenta', { p_user: row.id })).comparte_con;
  } catch (e) {
    return toast(e.message);
  }
  const error = h('p', { class: 'error', role: 'alert' });
  const yes = h('button', { class: 'stop', type: 'button' }, verb);
  const box = h('dialog', { 'aria-labelledby': 'ask', onclose: () => box.remove() }, h('div', null,
    h('h2', { id: 'ask' }, '¿' + verb + ' a ' + row.nombre + '?'),
    h('p', null, 'Se cierran sus sesiones y la app deja de abrirse con esta cuenta.'),
    h('p', null, 'También se bloquean sus dispositivos' + (row.dispositivos ? ' (' + row.dispositivos + ')' : '') +
      ' para cualquier otra cuenta, menos la tuya. Puedes deshacerlo con «Desbloquear».'),
    shared.length > 0 && h('p', { class: 'break' }, 'Otras cuentas que se quedan fuera en ellos: ' + shared.join(', ') + '.'),
    error,
    h('div', { class: 'tools' },
      h('button', { class: 'quiet', type: 'button', onclick: () => box.close() }, 'Cancelar'), yes)));
  yes.addEventListener('click', async () => {
    yes.disabled = true;
    try {
      const done = await change(row, 'bloquear', row.nombre + (verb === 'Rechazar' ? ': acceso rechazado' : ': cuenta bloqueada'));
      const others = (done?.dispositivos ?? []).filter((d) => d.resultado.includes(';'));
      if (!others.length) return box.close();
      const close = h('button', { class: 'main', type: 'button', onclick: () => box.close() }, 'Entendido');
      box.firstChild.replaceChildren(
        h('h2', { id: 'ask' }, row.nombre + ' ya no tiene acceso'),
        h('p', null, 'Otras cuentas usaron sus dispositivos. Si también son suyas, bloquéalas; si son de otra persona, ábrelas y pulsa «Desbloquear».'),
        ...others.map((d) => h('p', { class: 'break' }, h('strong', null, d.modelo || 'Dispositivo sin identificar'), ': ' + d.resultado)),
        h('div', { class: 'tools' }, close));
      close.focus();
    } catch (e) {
      yes.disabled = false;
      error.textContent = e.message;
    }
  });
  document.body.append(box);
  box.showModal();
}

const open = (id, name) => h('a', { class: 'link', href: '#/cuenta/' + id }, name || 'Sin nombre');

async function accounts() {
  const all = await rpc('panel_cuentas');
  for (const u of all) u.nombre ||= u.correo;
  const waiting = all.filter((u) => u.acceso === 'pendiente');
  const count = (a) => all.filter((u) => u.acceso === a).length;
  const list = h('div');
  const draw = () => {
    const q = filters.q.toLowerCase();
    const rows = all.filter((u) => (u.nombre + ' ' + u.correo).toLowerCase().includes(q) && (!filters.access || u.acceso === filters.access));
    list.replaceChildren(rows.length ? table('wide', ['Cuenta', 'Acceso', 'Última conexión', 'Lo último que vio', 'Dispositivos', 'Títulos'], rows.map((u) => [
      h('td', null, open(u.id, u.nombre), h('div', { class: 'muted small' }, u.correo)),
      h('td', null, access(u.acceso), stuckNote(u)),
      when(u.ultimo_uso),
      u.ultimo_visto && h('td', null, u.ultimo_visto.titulo, h('div', { class: 'muted small' }, progress(u.ultimo_visto) + '. ' + seen(u.ultimo_visto))),
      u.dispositivos && h('td', null, u.dispositivos, u.version && h('div', { class: 'muted small' }, u.version.split('+')[0])),
      h('td', { class: 'num' }, u.titulos),
    ])) : h('p', { class: 'muted' }, 'Ninguna cuenta coincide. Borra la búsqueda o cambia el acceso.'));
  };
  draw();
  return [
    waiting.length > 0 && h('section', { class: 'waiting' },
      h('h2', null, waiting.length === 1 ? 'Una cuenta espera tu permiso' : waiting.length + ' cuentas esperan tu permiso'),
      waiting.map((u) => h('div', null,
        h('div', { class: 'who' }, open(u.id, u.nombre), h('div', { class: 'muted break' }, u.correo)),
        h('div', { class: 'from' }, u.dispositivos || 'Dispositivo sin identificar', h('div', { class: 'muted' }, 'Se registró: ' + when(u.alta)), stuckNote(u)),
        h('div', { class: 'tools' }, approve(u), refuse(u, 'Rechazar'))))),
    h('section', null,
      h('div', { class: 'bar' },
        h('div', null, h('h1', null, 'Cuentas'), h('p', { class: 'muted' },
          count('aprobado') + ' con acceso, ' + plural(waiting.length, 'pendiente', 'pendientes') + ' y ' + plural(count('bloqueado'), 'bloqueada', 'bloqueadas'))),
        h('div', { class: 'tools' },
          h('input', { class: 'field', type: 'search', placeholder: 'Buscar nombre o correo', 'aria-label': 'Buscar nombre o correo', value: filters.q, oninput: (e) => { filters.q = e.target.value; draw(); } }),
          pickList('Todos los accesos', 'Acceso', Object.entries(ACCESS), filters.access, (v) => { filters.access = v; draw(); }))),
      list),
  ];
}

function pickList(all, label, options, value, pick) {
  const box = h('select', { class: 'field', 'aria-label': label, onchange: (e) => pick(e.target.value) },
    h('option', { value: '' }, all), options.map(([v, text]) => h('option', { value: v }, text)));
  box.value = value;
  return box;
}

async function account(id) {
  const data = await rpc('panel_cuenta', { p_user: id });
  const back = h('a', { class: 'back', href: '#/cuentas' }, 'Volver a Cuentas');
  if (!data) return [h('section', null, back, h('p', null, 'Esa cuenta ya no existe.'))];
  const u = data.cuenta;
  u.nombre ||= u.correo;
  const last = data.visto[0];
  const hidden = u.titulos - data.titulos.length;

  const filter = { q: '', state: '' };
  const list = h('div');
  const draw = () => {
    const rows = data.titulos.filter((t) => (t.titulo || '').toLowerCase().includes(filter.q.toLowerCase()) && (!filter.state || t.estado === filter.state));
    list.replaceChildren(rows.length ? table('mid', ['Título', 'Tipo', 'Estado', 'Va por', 'Último cambio'], rows.map((t) => [
      h('td', null, t.titulo + (t.favorito ? ' ★' : '')), t.tipo, t.estado,
      t.tipo === 'Película' || !t.episodio ? null
        : t.tipo === 'Manga' ? 'Capítulo ' + t.episodio
        : (t.temporada ? 'T' + t.temporada + ', episodio ' : 'Episodio ') + t.episodio,
      t.cambio && when(t.cambio),
    ])) : h('p', { class: 'muted' }, 'Ningún título que mostrar.'));
  };
  draw();

  const total = data.tiempo.reduce((sum, d) => sum + d.segundos, 0);
  const times = h('section');
  const drawTimes = (chosen) => {
    const by = new Map(data.tiempo.map((d) => [d.dia, d.segundos]));
    const points = lastDays(30, dayKey.format(new Date())).map((key) => ({ key, value: by.get(key) || 0, text: day(key) + ': ' + lasted(by.get(key) || 0) }));
    times.replaceChildren(h('div', null, h('h2', null, 'Tiempo viendo'),
      h('p', { class: 'muted' }, lasted(total) + ' en 30 días. ' + points.find((p) => p.key === chosen).text + '.')),
      ...chart(points, chosen, drawTimes));
  };
  if (total) drawTimes(dayKey.format(new Date()));

  return [
    h('section', null, back,
      h('div', { class: 'bar' },
        h('div', null, h('h1', null, u.nombre), h('p', { class: 'muted break' }, u.correo)),
        h('div', { class: 'tools' }, access(u.acceso),
          u.autor ? h('span', { class: 'muted' }, 'Tu cuenta')
            : u.acceso === 'pendiente' ? [approve(u), refuse(u, 'Rechazar')]
            : u.acceso === 'bloqueado' ? unblock(u)
            : [stuck(u) && unblock(u), refuse(u, 'Bloquear')])),
      stuck(u) && h('div', { class: 'break' },
        h('p', { class: 'bloqueado' }, 'No puede abrir la app en ' + u.bloqueos.map((b) =>
          b.modelo + (b.por ? ' (bloqueado con ' + b.por + ')' : '')).join(', ') + '.'),
        h('p', { class: 'muted' }, 'Al desbloquear, esos dispositivos quedan libres para cualquier cuenta con acceso.')),
      h('dl', null, [
        ['Última conexión', when(u.ultimo_uso)],
        ['Lo último que vio', last ? h('span', null, last.titulo, h('div', { class: 'muted small' }, progress(last) + '. ' + seen(last))) : 'Nada todavía'],
        ['Días activos en 30 días', u.dias_activos],
        ['Última copia guardada', when(u.ultima_copia)],
        ['Alta', when(u.alta)],
        ['Títulos', h('span', null, u.titulos, h('div', { class: 'muted small' }, u.viendo + ' viendo, ' + u.terminados + ' vistos, ' + u.pendientes + ' sin ver'))],
      ].map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))))),
    h('section', null, h('h2', null, 'Lo que ha visto'),
      data.visto.length ? table('mid', ['Título', 'Tipo', 'Por dónde iba', 'Cuándo'], data.visto.map((v) => [v.titulo, KIND[v.tipo] || v.tipo, progress(v), seen(v)]))
        : h('p', { class: 'muted' }, 'Todavía no ha visto nada.'),
      data.visto.some((v) => !v.momento) && h('p', { class: 'muted small' }, 'Del manga y de lo marcado a mano, la app solo guarda el día.')),
    total > 0 && times,
    h('section', null, h('h2', null, 'Conexiones'),
      data.conexiones.length ? table('mid', ['Día', 'Desde', 'Hasta', 'Dispositivo', 'Versión'], data.conexiones.map((c) => [
        day(dayKey.format(new Date(c.desde))), time(c.desde), 'Sobre las ' + time(c.hasta), c.dispositivo, c.version.split('+')[0],
      ])) : h('p', { class: 'muted' }, 'Sin horas guardadas todavía. Se apuntan cada vez que abre la app.')),
    h('section', null, h('h2', null, 'Dispositivos'),
      data.dispositivos.length ? table('mid', ['Modelo', 'Sistema', 'Versión', 'Última apertura', 'Última copia', 'Primera vez'], data.dispositivos.map((d) => [
        d.modelo, d.sistema, d.version.split('+')[0], when(d.ultima_apertura), when(d.ultima_copia), when(d.primera_vez),
      ])) : h('p', { class: 'muted' }, u.dispositivos ? u.dispositivos + ', aún sin acceso.' : 'Ninguno registrado.')),
    h('section', null,
      h('div', { class: 'bar' },
        h('div', null, h('h2', null, 'Títulos'), hidden > 0 && h('p', { class: 'muted' }, plural(hidden, 'oculto con PIN no se muestra', 'ocultos con PIN no se muestran'))),
        h('div', { class: 'tools' },
          h('input', { class: 'field', type: 'search', placeholder: 'Buscar título', 'aria-label': 'Buscar título', oninput: (e) => { filter.q = e.target.value; draw(); } }),
          pickList('Todos los estados', 'Estado', [...new Set(data.titulos.map((t) => t.estado))].filter(Boolean).sort().map((s) => [s, s]), '', (v) => { filter.state = v; draw(); }))),
      list),
  ];
}

async function activity() {
  const rows = await rpc('panel_actividad');
  const box = h('section');
  // Los días del servidor son UTC.
  const today = new Date().toISOString().slice(0, 10);
  const draw = (chosen) => {
    const on = (key) => rows.filter((r) => r.dia === key);
    const points = lastDays(30, today).map((key) => {
      const n = new Set(on(key).map((r) => r.id)).size;
      return { key, value: n, text: day(key) + ': ' + plural(n, 'cuenta', 'cuentas') };
    });
    const list = on(chosen);
    box.replaceChildren(
      h('div', null, h('h1', null, 'Actividad'), h('p', { class: 'muted' }, 'Cuentas que abrieron la app cada día. ' + points.find((p) => p.key === chosen).text + '.')),
      ...chart(points, chosen, draw),
      h('h2', null, 'Quién entró' + (/^\d/.test(day(chosen)) ? ' el ' : ' ') + day(chosen).toLowerCase()),
      list.length ? table('mid', ['Cuenta', 'Primera hora', 'Última hora', 'Veces', 'Dispositivo', 'Versión'], list.map((r) => [
        h('td', null, open(r.id, r.nombre)), r.desde && time(r.desde), r.hasta && time(r.hasta), r.veces || null, r.dispositivo, r.version.split('+')[0],
      ])) : h('p', { class: 'muted' }, 'Nadie abrió la app ese día.'));
  };
  draw(today);
  return [box];
}

async function failures() {
  const rows = await rpc('panel_errores');
  return [h('section', null,
    h('div', null, h('h1', null, 'Errores'), h('p', { class: 'muted' }, 'De los últimos 30 días. Llegan sin nombre ni correo: no se sabe a quién le pasó.')),
    rows.length ? h('div', null, rows.map((e) => h('details', { class: 'fail' },
      h('summary', null,
        h('div', null, h('strong', { class: 'break' }, e.fallo), h('div', { class: 'muted break' }, [e.detalle, e.donde, e.codigo].filter(Boolean).join('. '))),
        h('div', null, e.version.split('+')[0], h('div', { class: 'muted' }, e.sistema === 'android' ? 'Android' : 'Windows')),
        h('div', null, h('strong', null, plural(e.veces, 'vez', 'veces')), h('div', { class: 'muted' }, day(e.ultimo_dia))),
        h('span', { class: 'show' })),
      h('pre', null, e.traza || 'Sin traza.')))) : h('p', { class: 'muted' }, 'Sin errores.'))];
}

// Dentro de otra página podría engañarte para pulsar un botón.
if (window.top === window.self) {
  window.addEventListener('hashchange', () => { if (session) route(); });
  login();
}
