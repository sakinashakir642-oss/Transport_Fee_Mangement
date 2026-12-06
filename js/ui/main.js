/* main.js — start the app: create/seed data, render, background tick. */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;

  async function start() {
    let app;
    try {
      app = TF.createApp();
    } catch (e) {
      document.getElementById('app').innerHTML = '<div style="padding:2rem"><h1>Cannot start</h1><p>' + TF.util.esc(e.message) + '</p><p>This system stores its data in the browser (localStorage). Please allow site data for this page.</p></div>';
      return;
    }
    UI.app = app;
    if (!app.isSeeded()) {
      document.getElementById('app').innerHTML = '<p style="padding:2rem">Preparing demo data…</p>';
      await app.seed();
    }
    window.addEventListener('hashchange', () => UI.render());
    // Another tab (e.g. the office) changed data: pick it up.
    window.addEventListener('storage', (e) => {
      if (!e.key || !e.key.startsWith('tfps.')) return;
      if (e.key === 'tfps.db.v1.rev' && e.newValue === null) { location.reload(); return; }
      if (app.sync() || e.key === 'tfps.clockOffset') UI.refresh(e.key === 'tfps.clockOffset');
    });
    UI.render();

    // Background work: bank settlements, webhooks, reconciliation (every 2 s).
    setInterval(async () => {
      if (!UI.app) return;
      const before = app.db.rev + ':' + app.gatewayStore.rev;
      try { await app.tick(); } catch (e) { console.error('tick failed', e); }
      const after = app.db.rev + ':' + app.gatewayStore.rev;
      if (before !== after) UI.refresh(false);
    }, 2000);
    setInterval(() => UI.updateCountdowns(), 1000);
  }

  window.addEventListener('error', (e) => { if (UI.toast) UI.toast('Unexpected error: ' + e.message, 'error'); });
  window.addEventListener('unhandledrejection', (e) => {
    const msg = e.reason && e.reason.message ? e.reason.message : String(e.reason);
    if (UI.toast) UI.toast(msg, 'error');
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
