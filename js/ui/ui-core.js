/*
 * ui-core.js — tiny hash router, layout, session, simulation toolbar, modal,
 * toasts and shared UI helpers. Views register themselves with UI.register().
 *
 * A view definition:
 *   { role: 'student'|'office'|'staff'|'public', title, nav,
 *     render(ctx) -> html, mount?(root, ctx), live?: bool | (ctx)=>bool,
 *     actions?: { name(el, ctx, event) }, forms?: { name(data, form, ctx) },
 *     changes?: { name(el, ctx) } }
 * Elements use data-act="name" (click), data-change="name", forms data-form="name".
 */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const U = TF.util;
  const esc = U.esc;

  const UI = (TF.ui = {
    views: [], app: null, current: null, state: {},
    globalActions: {}, nav: { student: [], office: [], staff: [] },
  });

  UI.esc = esc;
  UI.money = U.money;

  UI.register = function (pattern, def) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/?]+)'; }) + '$');
    UI.views.push({ pattern, re, keys, def });
    if (def.nav) UI.nav[def.role].push({ path: pattern, label: def.nav, group: def.navGroup || '', badge: def.navBadge, order: def.navOrder || 0 });
  };

  UI.match = function (path) {
    for (const v of UI.views) {
      const m = v.re.exec(path);
      if (m) {
        const params = {};
        v.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return { view: v, params };
      }
    }
    return null;
  };

  UI.parseHash = function () {
    const raw = (location.hash || '').replace(/^#/, '') || '/login';
    const [path, qs] = raw.split('?');
    const query = {};
    (qs || '').split('&').filter(Boolean).forEach((p) => {
      const [k, v] = p.split('=');
      query[decodeURIComponent(k)] = decodeURIComponent(v || '');
    });
    return { path, query };
  };

  UI.go = function (path) {
    if (location.hash === '#' + path) UI.render();
    else location.hash = path;
  };

  /* ------------------------------ session ------------------------------ */
  const SESSION_KEY = 'tfps.session';
  const SESSION_IDLE_MS = 60 * 60000;
  UI.session = {
    get() { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch (e) { return null; } },
    set(user) { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ userId: user.id, lastActive: Date.now() })); },
    touch() { const s = this.get(); if (s) { s.lastActive = Date.now(); sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } },
    clear() { sessionStorage.removeItem(SESSION_KEY); },
  };

  UI.restoreUser = function () {
    const app = UI.app;
    const s = UI.session.get();
    if (!s || Date.now() - s.lastActive > SESSION_IDLE_MS) {
      if (s) { UI.session.clear(); UI.toast('Your session expired. Please log in again.', 'warn'); }
      app.currentUser = null;
      return null;
    }
    const u = app.auth.getUser(s.userId);
    if (!u || u.active === false) { UI.session.clear(); app.currentUser = null; return null; }
    app.currentUser = u;
    UI.session.touch();
    return u;
  };

  function clearToasts() { const box = document.getElementById('toasts'); if (box) box.innerHTML = ''; }
  UI.login = function (user) {
    clearToasts();
    UI.session.set(user);
    UI.app.currentUser = user;
    UI.state = {};
    UI.go(UI.homeFor(user.role));
  };
  UI.logout = function () {
    if (UI.app.currentUser) UI.app.auditTx('LOGOUT', {}, { id: UI.app.currentUser.id, label: UI.app.currentUser.loginId });
    UI.session.clear();
    UI.app.currentUser = null;
    UI.state = {};
    clearToasts();
    UI.go('/login');
  };
  UI.homeFor = (role) => ({ student: '/s/home', office: '/o/home', staff: '/b/scan' })[role] || '/login';

  /* ------------------------------ rendering ---------------------------- */
  const ROLE_LABEL = { student: 'Student', office: 'Transport office', staff: 'Bus staff' };

  function topbar(user) {
    return '<header class="topbar">'
      + '<a class="brand" href="#' + (user ? UI.homeFor(user.role) : '/login') + '"><span class="brand-mark">FT</span><span>FAST Transport<small>Campus Transport Fee Payment System</small></span></a>'
      + '<span class="spacer"></span>'
      + (user ? '<div class="userchip"><span class="role">' + esc(ROLE_LABEL[user.role]) + '</span><span>' + esc(user.name) + ' <span style="opacity:.7">(' + esc(user.loginId) + ')</span></span>'
        + '<button class="btn btn-sm btn-ghost" data-act="logout">Log out</button></div>' : '')
      + '</header>';
  }

  function simbar() {
    const app = UI.app;
    const shifted = app.clock.isShifted();
    return '<div class="simbar no-print" role="region" aria-label="Simulation controls">'
      + '<strong>Simulation</strong><span>System time:</span>'
      + '<span class="clock' + (shifted ? ' shifted' : '') + '" id="simclock">' + esc(U.fmtDateTime(app.now())) + '</span>'
      + '<button class="btn btn-sec" data-act="clock" data-ms="3600000" title="Move the system clock forward 1 hour">+1 h</button>'
      + '<button class="btn btn-sec" data-act="clock" data-ms="86400000">+1 day</button>'
      + '<button class="btn btn-sec" data-act="clock" data-ms="604800000">+7 days</button>'
      + '<button class="btn btn-sec" data-act="clock-due" title="Jump to 3 days after the fee due date">After due date</button>'
      + '<button class="btn btn-sec" data-act="clock-end" title="Jump to the day after the semester ends">After semester end</button>'
      + (shifted ? '<button class="btn btn-sec" data-act="clock-reset">Real time</button>' : '')
      + '<span class="sep"></span><span>Payments are simulated — no real money.</span><span class="sep"></span>'
      + '<a href="#/dev/tests">Automated tests</a><a href="#/dev/load">Load test</a>'
      + '<button class="btn btn-sec" data-act="reset-data" title="Delete all data and reload the demo data">Reset demo data</button>'
      + '</div>';
  }

  function sidebar(user, path) {
    const items = UI.nav[user.role].slice().sort((a, b) => a.order - b.order);
    let html = '<nav class="sidebar no-print" aria-label="Main">';
    let group = null;
    for (const it of items) {
      if (it.group !== group) { group = it.group; if (group) html += '<div class="navgroup">' + esc(group) + '</div>'; }
      const active = path === it.path || (it.path !== '/' && path.startsWith(it.path + '/'));
      let badge = '';
      if (it.badge) { try { const n = it.badge(UI.app, user); if (n) badge = '<span class="count">' + n + '</span>'; } catch (e) { /* ignore */ } }
      html += '<a href="#' + it.path + '"' + (active ? ' class="active"' : '') + '>' + esc(it.label) + badge + '</a>';
    }
    return html + '</nav>';
  }

  UI.render = function () {
    const app = UI.app;
    const root = document.getElementById('app');
    if (!app) return;
    app.sync();
    const { path, query } = UI.parseHash();
    const user = UI.restoreUser();
    const m = UI.match(path);
    if (!m) { UI.go(user ? UI.homeFor(user.role) : '/login'); return; }
    const def = m.view.def;
    if (def.role !== 'public' && def.role !== 'any') {
      if (!user) { UI.state.afterLogin = path; UI.go('/login'); return; }
      if (user.role !== def.role) { UI.go(UI.homeFor(user.role)); return; }
    }
    if (def.guestOnly && user) { UI.go(UI.homeFor(user.role)); return; }
    const ctx = { app, user, params: m.params, query, path, U, esc, UI };
    let body;
    try { body = def.render(ctx); } catch (e) {
      console.error(e);
      body = '<div class="notice n-bad"><h3>Something went wrong</h3><p>' + esc(e.message) + '</p></div>';
    }
    const showShell = user && def.role !== 'public';
    root.innerHTML = topbar(user) + simbar()
      + (showShell ? '<div class="shell">' + sidebar(user, path) + '<main id="view">' + body + '</main></div>'
        : '<main id="view" class="' + (def.wide ? '' : 'public-wrap') + '">' + body + '</main>');
    UI.current = { def, ctx, path };
    document.title = (def.title ? (typeof def.title === 'function' ? def.title(ctx) : def.title) + ' · ' : '') + 'FAST Transport';
    if (def.mount) { try { def.mount(document.getElementById('view'), ctx); } catch (e) { console.error(e); } }
    UI.updateCountdowns();
  };

  /** Re-render the current view unless the user is typing or a modal is open. */
  UI.refresh = function (force) {
    if (!UI.current) return;
    if (!force) {
      if (document.querySelector('.modal-back')) return;
      const a = document.activeElement;
      if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && document.getElementById('view').contains(a)) return;
      const live = UI.current.def.live;
      if (!(typeof live === 'function' ? live(UI.current.ctx) : live)) return;
    }
    const y = window.scrollY;
    UI.render();
    window.scrollTo(0, y);
  };

  /* ----------------------------- events -------------------------------- */
  UI.run = async function (fn, busyEl) {
    const prev = busyEl ? busyEl.disabled : false;
    if (busyEl) busyEl.disabled = true;
    try {
      return await fn();
    } catch (e) {
      console.warn(e);
      UI.showError(e, busyEl);
      return undefined;
    } finally {
      if (busyEl && document.body.contains(busyEl)) busyEl.disabled = prev;
    }
  };

  UI.showError = function (e, near) {
    const msg = (e && e.message) || String(e);
    const form = near && near.closest ? near.closest('form') : null;
    const box = form ? form.querySelector('.form-error') : null;
    if (box) { box.textContent = msg; box.scrollIntoView({ block: 'nearest' }); }
    else UI.toast(msg, 'error');
  };

  function handlerFor(kind, name) {
    const cur = UI.current;
    const map = cur && cur.def[kind];
    if (map && map[name]) return map[name];
    if (kind === 'actions' && UI.globalActions[name]) return UI.globalActions[name];
    return null;
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.closest('.modal-back[data-own]')) return;
    const fn = handlerFor('actions', el.dataset.act);
    if (!fn) return;
    if (el.tagName === 'A' || el.tagName === 'BUTTON') e.preventDefault();
    UI.run(() => fn(el, UI.current.ctx, e), el.tagName === 'BUTTON' ? el : null);
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    const fn = handlerFor('changes', el.dataset.change);
    if (fn) UI.run(() => fn(el, UI.current.ctx, e));
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (!el) return;
    const fn = handlerFor('inputs', el.dataset.input);
    if (fn) UI.run(() => fn(el, UI.current.ctx, e));
  });
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    const fn = handlerFor('forms', form.dataset.form);
    if (!fn) return;
    const box = form.querySelector('.form-error');
    if (box) box.textContent = '';
    const btn = e.submitter || form.querySelector('[type=submit]');
    UI.run(() => fn(UI.formData(form), form, UI.current.ctx, btn), btn);
  });

  UI.formData = function (form) {
    const out = {};
    new FormData(form).forEach((v, k) => { out[k] = typeof v === 'string' ? v : ''; });
    form.querySelectorAll('input[type=checkbox][name]').forEach((c) => { out[c.name] = c.checked; });
    return out;
  };

  /* ---------------------- global (toolbar) actions --------------------- */
  UI.globalActions.logout = () => UI.logout();
  UI.globalActions.clock = (el) => {
    UI.app.clock.advance(Number(el.dataset.ms));
    UI.toast('System clock moved forward to ' + U.fmtDateTime(UI.app.now()), 'warn');
    UI.afterClockChange();
  };
  UI.globalActions['clock-due'] = () => {
    const s = UI.app.catalog.settings();
    const t = U.startOfDay(U.addDaysYMD(s.dueDate, 3)) + 10 * 3600000;
    if (t <= UI.app.now()) { UI.toast('The due date has already passed on the simulated clock.', 'warn'); return; }
    UI.app.clock.set(t);
    UI.toast('Jumped to ' + U.fmtDateTime(t) + ' (3 days after the due date).', 'warn');
    UI.afterClockChange();
  };
  UI.globalActions['clock-end'] = () => {
    const s = UI.app.catalog.settings();
    const t = U.startOfDay(U.addDaysYMD(s.endDate, 1)) + 8 * 3600000;
    if (t <= UI.app.now()) { UI.toast('The semester has already ended on the simulated clock.', 'warn'); return; }
    UI.app.clock.set(t);
    UI.toast('Jumped to ' + U.fmtDateTime(t) + ' (semester over — passes expire).', 'warn');
    UI.afterClockChange();
  };
  UI.globalActions['clock-reset'] = () => {
    UI.app.clock.reset();
    UI.toast('Back to real time.', 'ok');
    UI.afterClockChange();
  };
  UI.afterClockChange = async () => {
    await UI.app.tick();
    UI.render();
  };
  UI.globalActions['reset-data'] = async () => {
    const ok = await UI.confirm('Reset demo data?', 'This deletes all accounts, payments, passes and settings in this browser and reloads the demo data. You will be logged out.', 'Reset everything', true);
    if (!ok) return;
    UI.app.resetAll();
    UI.session.clear();
    await UI.app.seed();
    UI.toast('Demo data restored.', 'ok');
    UI.go('/login');
  };

  /* ------------------------------ widgets ------------------------------ */
  UI.toast = function (msg, kind) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast ' + (kind || '');
    t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.remove(), kind === 'error' ? 6500 : 4200);
  };

  /**
   * Open a modal. opts: { title, body (html), wide, foot (html), onSubmit(data, form, close), onMount(el, close) }
   * If body contains a <form>, its submit calls onSubmit. Elements with data-close close the modal.
   */
  UI.modal = function (opts) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.setAttribute('data-own', '1');
    back.innerHTML = '<div class="modal' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-label="' + esc(opts.title) + '">'
      + '<div class="modal-head"><h2>' + esc(opts.title) + '</h2><button class="xbtn" data-close aria-label="Close">×</button></div>'
      + '<div class="modal-body">' + opts.body + '</div>'
      + (opts.foot ? '<div class="modal-foot">' + opts.foot + '</div>' : '')
      + '</div>';
    document.body.appendChild(back);
    const prevFocus = document.activeElement;
    function close() {
      back.remove();
      document.removeEventListener('keydown', onKey);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      if (opts.onClose) opts.onClose();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => {
      if (e.target === back || e.target.closest('[data-close]')) { e.preventDefault(); close(); return; }
      const actEl = e.target.closest('[data-mact]');
      if (actEl && opts.actions && opts.actions[actEl.dataset.mact]) {
        e.preventDefault();
        UI.run(() => opts.actions[actEl.dataset.mact](actEl, close), actEl);
      }
    });
    const form = back.querySelector('form');
    if (form && opts.onSubmit) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const box = form.querySelector('.form-error');
        if (box) box.textContent = '';
        const btn = back.querySelector('[type=submit]');
        UI.run(() => opts.onSubmit(UI.formData(form), form, close), btn);
      });
    }
    const first = back.querySelector('input:not([type=hidden]), select, textarea, button.btn');
    if (first) first.focus();
    if (opts.onMount) opts.onMount(back, close);
    return { close, el: back };
  };

  UI.confirm = function (title, message, okLabel, danger) {
    return new Promise((resolve) => {
      let answered = false;
      const m = UI.modal({
        title, body: '<p>' + esc(message) + '</p>',
        foot: '<button class="btn btn-sec" data-close>Cancel</button><button class="btn ' + (danger ? 'btn-danger' : '') + '" data-mact="ok">' + esc(okLabel || 'OK') + '</button>',
        actions: { ok: (el, close) => { answered = true; close(); resolve(true); } },
        onClose: () => { if (!answered) resolve(false); },
      });
      return m;
    });
  };

  UI.download = function (filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };

  UI.copy = async function (text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove();
    }
    UI.toast('Copied to clipboard.', 'ok');
  };

  const STATUS_BADGE = {
    succeeded: ['Paid', 'b-ok'], paid: ['Paid', 'b-ok'], active: ['Active', 'b-ok'], completed: ['Completed', 'b-ok'], processed: ['Processed', 'b-ok'], resolved: ['Resolved', 'b-ok'], VALID: ['Valid', 'b-ok'],
    processing: ['Processing', 'b-info'], pending_confirmation: ['Awaiting confirmation', 'b-warn'], pending: ['Pending', 'b-warn'], awaiting_payment: ['Awaiting payment', 'b-warn'], open: ['Open', 'b-warn'],
    unpaid: ['Unpaid', 'b-bad'], failed: ['Failed', 'b-bad'], reversed: ['Reversed', 'b-bad'], needs_review: ['Needs review', 'b-bad'], revoked: ['Revoked', 'b-bad'],
    refunded: ['Refunded', 'b-info'], duplicate: ['Duplicate · refunded', 'b-info'], cancelled: ['Cancelled', ''], superseded: ['Superseded', ''], not_registered: ['No route', ''], expired: ['Expired', ''], void: ['Void', ''],
  };
  UI.badge = function (status, label) {
    const b = STATUS_BADGE[status] || [status, ''];
    return '<span class="badge ' + b[1] + '">' + esc(label || b[0]) + '</span>';
  };

  UI.routeLabel = function (routeId) {
    const r = UI.app.catalog.route(routeId);
    return r ? r.code + ' · ' + r.name : '—';
  };
  UI.stopLabel = function (routeId, stopId) {
    const s = UI.app.catalog.stop(routeId, stopId);
    return s ? s.name + (s.pickupTime ? ' (' + s.pickupTime + ')' : '') : '—';
  };

  UI.table = function (columns, rows, emptyText, foot) {
    let h = '<div class="table-wrap"><table><thead><tr>' + columns.map((c) => '<th' + (c.num ? ' class="num"' : '') + '>' + esc(c.label) + '</th>').join('') + '</tr></thead><tbody>';
    if (!rows.length) h += '<tr><td class="empty" colspan="' + columns.length + '">' + esc(emptyText || 'Nothing to show.') + '</td></tr>';
    for (const r of rows) h += '<tr>' + columns.map((c) => '<td' + (c.num ? ' class="num"' : '') + '>' + c.html(r) + '</td>').join('') + '</tr>';
    h += '</tbody>' + (foot || '') + '</table></div>';
    return h;
  };

  /** Decorative visual code for a pass, derived from its signed code. (Simulation — staff paste/scan the text code.) */
  UI.codeVisual = function (text, size) {
    const n = 29;
    size = size || 150;
    let hex = '', seed = String(text);
    while (hex.length < (n * n) / 4 + 8) { seed = TF.crypto.sha256(seed); hex += seed; }
    const bit = (i) => (parseInt(hex[i >> 2], 16) >> (i & 3)) & 1;
    const finder = (x, y) => {
      const out = [];
      for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
        const ring = i === 0 || i === 6 || j === 0 || j === 6;
        const core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
        if (ring || core) out.push([x + i, y + j]);
      }
      return out;
    };
    const inFinder = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8);
    const cells = [].concat(finder(0, 0), finder(n - 7, 0), finder(0, n - 7));
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!inFinder(x, y) && bit(y * n + x)) cells.push([x, y]);
    const rects = cells.map(([x, y]) => '<rect x="' + x + '" y="' + y + '" width="1" height="1"/>').join('');
    return '<svg role="img" aria-label="Pass visual code" width="' + size + '" height="' + size + '" viewBox="-2 -2 ' + (n + 4) + ' ' + (n + 4) + '" shape-rendering="crispEdges" style="background:#fff;border-radius:6px"><g fill="#0d3533">' + rects + '</g></svg>';
  };

  /** Live countdowns: <span data-countdown="timestamp">. */
  UI.updateCountdowns = function () {
    const now = UI.app.now();
    document.querySelectorAll('[data-countdown]').forEach((el) => {
      const left = Number(el.dataset.countdown) - now;
      el.textContent = left > 0 ? U.fmtDuration(left) : 'expired';
      if (left <= 0 && el.dataset.expiredRefresh && !el.dataset.fired) { el.dataset.fired = '1'; UI.refresh(true); }
    });
    const c = document.getElementById('simclock');
    if (c) c.textContent = U.fmtDateTime(now);
  };
})();
