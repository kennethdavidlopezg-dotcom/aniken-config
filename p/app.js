// Perfil público de Aniken: lee con la anon key lo que el usuario decidió
// compartir (aniken_profile_get en supabase/schema.sql de la app). Todo el
// contenido se pinta con textContent: nada de lo que llega se interpreta
// como HTML.
(() => {
  'use strict';

  const SUPABASE = 'https://hkbirbusbjfjkadheomg.supabase.co';
  const ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh' +
    'rYmlyYnVzYmpmamthZGhlb21nIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIwOTA1NjcsIm' +
    'V4cCI6MjEwNzY2NjU2N30.FTfpw9MRC1dBq9pNAPjiUmGJbk4jFzoxjdPES60oLto';
  const DOWNLOAD =
    'https://github.com/kennethdavidlopezg-dotcom/aniken-config/releases/latest';

  const TEXT = {
    es: {
      loading: 'Cargando…',
      missing: 'Este perfil ya no se comparte o el enlace no es correcto.',
      failed: 'No se pudo cargar el perfil. Prueba de nuevo en un rato.',
      subtitle: 'Su anime y manga en Aniken',
      download: 'Descargar Aniken',
      yearOf: (y) => `Su ${y}`,
      episodes: 'episodios',
      hours: 'horas viendo anime',
      streak: 'días de racha',
      chapters: 'capítulos de manga',
      top: 'Lo que más vio',
      lists: 'Sus listas',
      watching: 'Viendo',
      completed: 'Completados',
      favorites: 'Favoritos',
      emptyList: 'Esta lista está vacía.',
      footer: (name) =>
        `Perfil compartido desde Aniken. Se actualiza cuando ${name} cambia sus listas.`,
    },
    en: {
      loading: 'Loading…',
      missing: 'This profile is no longer shared or the link is wrong.',
      failed: 'Could not load the profile. Try again in a while.',
      subtitle: 'Their anime and manga on Aniken',
      download: 'Get Aniken',
      yearOf: (y) => `Their ${y}`,
      episodes: 'episodes',
      hours: 'hours of anime',
      streak: 'day streak',
      chapters: 'manga chapters',
      top: 'Most watched',
      lists: 'Their lists',
      watching: 'Watching',
      completed: 'Completed',
      favorites: 'Favorites',
      emptyList: 'This list is empty.',
      footer: (name) =>
        `Profile shared from Aniken. It updates when ${name} changes their lists.`,
    },
  };

  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const browserLang = (navigator.language || 'es').startsWith('es') ? 'es' : 'en';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const child of children || []) if (child) node.append(child);
    return node;
  }

  const str = (v) => (typeof v === 'string' ? v : '');
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const fmt = (lang, v) => num(v).toLocaleString(lang === 'es' ? 'es-ES' : 'en-US');

  function safeImage(url) {
    try {
      const u = new URL(str(url));
      return u.protocol === 'https:' ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  function card(entry, rank) {
    const title = str(entry && entry.title);
    const image = safeImage(entry && entry.image);
    const cover = el('div', { class: 'cover' }, [
      image ? el('img', { src: image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
      rank ? el('span', { class: 'rank', text: String(rank) }) : null,
    ]);
    return el('li', {}, [
      cover,
      el('div', { class: 'title', text: title }),
      el('div', { class: 'detail', text: str(entry && entry.detail) }),
    ]);
  }

  function grid(entries, withRank) {
    return el('ol', { class: 'grid' }, entries.map((e, i) => card(e, withRank ? i + 1 : 0)));
  }

  function yearSection(t, lang, y) {
    const stats = [
      [y.episodes, t.episodes],
      [y.hours, t.hours],
      [y.streak, t.streak],
      [y.chapters, t.chapters],
    ].filter(([v]) => num(v) > 0);
    const top = Array.isArray(y.top) ? y.top.slice(0, 5) : [];
    return el('section', { class: 'year', 'aria-labelledby': 'yr' }, [
      el('div', {}, [
        el('div', { id: 'yr', class: 'eyebrow', text: t.yearOf(num(y.year) || new Date().getFullYear()) }),
        str(y.persona) ? el('h2', { text: y.persona }) : null,
        str(y.personaText) ? el('p', { text: y.personaText }) : null,
      ]),
      stats.length
        ? el('div', { class: 'stats' }, stats.map(([v, label]) =>
            el('div', { class: 'stat' }, [el('b', { text: fmt(lang, v) }), el('span', { text: label })])))
        : null,
      top.length ? el('div', {}, [el('div', { class: 'label', text: t.top }), grid(top, true)]) : null,
    ]);
  }

  function listsSection(t, data, keys) {
    const tabs = el('div', { class: 'tabs', role: 'tablist' });
    const body = el('div', { role: 'tabpanel' });
    const buttons = [];
    function show(key) {
      for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.key === key));
      const entries = Array.isArray(data[key]) ? data[key] : [];
      body.replaceChildren(entries.length ? grid(entries, false) : el('p', { class: 'empty', text: t.emptyList }));
    }
    for (const key of keys) {
      const b = el('button', { type: 'button', role: 'tab', text: t[key] });
      b.dataset.key = key;
      b.addEventListener('click', () => show(key));
      buttons.push(b);
      tabs.append(b);
    }
    show(keys[0]);
    return el('section', { 'aria-labelledby': 'ls' }, [
      el('div', { class: 'lists-head' }, [
        el('h2', { id: 'ls', text: t.lists }),
        keys.length > 1 ? tabs : null,
      ]),
      body,
    ]);
  }

  function render(data) {
    const lang = data.lang === 'en' ? 'en' : 'es';
    const t = TEXT[lang];
    const name = str(data.name).trim() || 'Aniken';
    document.documentElement.lang = lang;
    document.title = lang === 'en' ? `${name} on Aniken` : `${name} en Aniken`;

    const keys = ['watching', 'completed', 'favorites'].filter((k) => Array.isArray(data[k]));
    app.replaceChildren(
      el('header', {}, [
        el('div', { class: 'avatar', 'aria-hidden': 'true', text: name.charAt(0).toUpperCase() }),
        el('div', { class: 'who' }, [el('h1', { text: name }), el('p', { class: 'sub', text: t.subtitle })]),
        el('a', { class: 'pill', href: DOWNLOAD, rel: 'noopener', text: t.download }),
      ]),
      data.year && typeof data.year === 'object' ? yearSection(t, lang, data.year) : null,
      keys.length ? listsSection(t, data, keys) : null,
      el('footer', { text: t.footer(name) }),
    );
  }

  function fail(key) {
    status.textContent = TEXT[browserLang][key];
  }

  async function load() {
    app.replaceChildren(status);
    status.textContent = TEXT[browserLang].loading;
    const slug = decodeURIComponent(location.hash.slice(1)).trim();
    if (!/^[a-z0-9]{8,40}$/.test(slug)) return fail('missing');
    try {
      const res = await fetch(`${SUPABASE}/rest/v1/rpc/aniken_profile_get`, {
        method: 'POST',
        headers: {
          apikey: ANON_KEY,
          Authorization: `Bearer ${ANON_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_slug: slug }),
      });
      if (!res.ok) return fail('failed');
      const data = await res.json();
      if (!data || typeof data !== 'object') return fail('missing');
      render(data);
    } catch (_) {
      fail('failed');
    }
  }

  window.addEventListener('hashchange', load);
  load();
})();
