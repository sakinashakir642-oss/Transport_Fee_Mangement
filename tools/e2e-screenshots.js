#!/usr/bin/env node
/*
 * End-to-end check: drives headless Chrome/Edge through every role and screen,
 * fails on any JavaScript error, and saves screenshots to docs/screenshots/.
 *
 *     node tools/e2e-screenshots.js            (auto-detects Chrome or Edge)
 *     set BROWSER=C:\path\to\chrome.exe        (optional override)
 *
 * Uses only Node 22 built-ins (WebSocket, fetch) and the Chrome DevTools Protocol.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'docs', 'screenshots');
const PORT = 9333 + Math.floor(Math.random() * 500);
const candidates = [
  process.env.BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const browserPath = candidates.find((p) => fs.existsSync(p));
if (!browserPath) { console.error('No Chrome/Edge found. Set BROWSER=path'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let ws, msgId = 0;
const pending = new Map();

function send(method, params) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params: params || {} }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('Eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text) + '\n  in: ' + expr.slice(0, 120));
  return r.result.value;
}
async function waitFor(expr, timeout, label) {
  const end = Date.now() + (timeout || 8000);
  while (Date.now() < end) {
    try { if (await evaluate(expr)) return true; } catch (e) { /* page may be navigating */ }
    await sleep(150);
  }
  throw new Error('Timed out waiting for: ' + (label || expr));
}
let shot = 0;
async function screenshot(name) {
  await sleep(250);
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  shot++;
  const file = path.join(outDir, String(shot).padStart(2, '0') + '-' + name + '.png');
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('  📷 ' + path.relative(root, file));
}
async function go(hash) {
  await evaluate('location.hash = ' + JSON.stringify(hash) + '; true');
  await sleep(300);
  await assertNoRenderError(hash);
}
async function assertNoRenderError(where) {
  const bad = await evaluate("document.body.innerText.includes('Something went wrong')");
  if (bad) throw new Error('Render error on ' + where + ': ' + await evaluate("document.querySelector('.n-bad') && document.querySelector('.n-bad').innerText"));
}
async function login(role, id, pw) {
  await go('/login');
  await evaluate(`(function(){ const b=[...document.querySelectorAll('[data-act=role]')].find(x=>x.dataset.role==='${role}'); b.click(); return true; })()`);
  await sleep(150);
  await evaluate(`document.getElementById('lid').value=${JSON.stringify(id)}; document.getElementById('lpw').value=${JSON.stringify(pw)}; document.querySelector('form[data-form=login] [type=submit]').click(); true`);
  await waitFor("!location.hash.includes('/login')", 8000, 'login ' + id);
  await sleep(300);
}
async function logout() { await evaluate("TF.ui.logout(); true"); await sleep(200); }
async function click(selector) {
  const ok = await evaluate(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error('Element not found: ' + selector);
}
async function setValue(selector, value) {
  const ok = await evaluate(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.value=${JSON.stringify(value)}; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
  if (!ok) throw new Error('Field not found: ' + selector);
}
async function text() { return evaluate('document.getElementById("view") ? document.getElementById("view").innerText : document.body.innerText'); }
function check(cond, msg) { if (!cond) throw new Error('Check failed: ' + msg); console.log('  ✓ ' + msg); }

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(outDir, f));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tfps-e2e-'));
  const proc = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--window-size=1366,900', 'about:blank'], { stdio: 'ignore' });
  try {
    let targets;
    for (let i = 0; i < 50; i++) {
      try { targets = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json(); if (targets.find((t) => t.type === 'page')) break; } catch (e) { /* starting */ }
      await sleep(200);
    }
    const page = targets.find((t) => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.reject(new Error(p.method + ': ' + m.error.message)) : p.resolve(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        errors.push('Exception: ' + (m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text));
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        errors.push('console.error: ' + m.params.args.map((a) => a.value || a.description).join(' '));
      } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        errors.push('Log: ' + m.params.entry.text);
      }
    };
    await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
    const url = 'file:///' + path.join(root, 'index.html').replace(/\\/g, '/');
    await send('Page.navigate', { url });
    await waitFor("window.TF && TF.ui && TF.ui.app && document.querySelector('form[data-form=login]')", 15000, 'app start');
    console.log('App loaded from ' + url);
    await screenshot('login');

    // ---------- every registered view renders for its role ----------
    console.log('\nSmoke: every screen renders');
    const views = await evaluate('TF.ui.views.map(v => ({p: v.pattern, role: v.def.role}))');
    const users = { student: ['24K-0001', 'Student@123'], office: ['admin', 'Admin@123'], staff: ['staff01', 'Staff@123'] };
    for (const role of ['student', 'office', 'staff']) {
      await login(role, users[role][0], users[role][1]);
      for (const v of views.filter((x) => x.role === role)) {
        let p = v.p;
        if (p.includes(':id')) {
          const id = await evaluate(role === 'office' ? 'TF.ui.app.catalog.routes()[0].id' : "(TF.ui.app.db.all('receipts').find(r=>r.studentId===TF.ui.app.currentUser.id)||{}).id");
          p = p.replace(':id', id);
        }
        if (p.includes(':invoiceId')) continue;
        await go(p);
        console.log('  ✓ ' + role + ' ' + p);
      }
      await logout();
    }

    // ---------- student: choose route, pay, receipt, pass ----------
    console.log('\nStudent flow (scenario 1)');
    await login('student', '24K-0025', 'Student@123');
    await screenshot('student-dashboard-new');
    await go('/s/route');
    await evaluate("document.querySelector('.route-card input[type=radio]').click(); true");
    await screenshot('student-choose-route');
    await click('form[data-form=select-route] [type=submit]');
    await waitFor("location.hash === '#/s/pay'", 5000);
    await screenshot('student-review-fee');
    await click('[data-act=quote]');
    await waitFor("document.querySelector('form[data-form=pay]')", 5000, 'pay form');
    await setValue('#cn', '4242 4242 4242 4242'); await setValue('#ce', '12/30'); await setValue('#cc', '123');
    await screenshot('student-pay-card');
    await click('#paybtn');
    await waitFor("location.hash.startsWith('#/s/receipt/')", 8000, 'receipt after payment');
    check((await text()).includes('PAID'), 'receipt generated after payment');
    await screenshot('student-receipt');
    await go('/s/pass');
    check((await text()).includes('VALID'), 'pass is active');
    await screenshot('student-bus-pass');
    await go('/s/history');
    await screenshot('student-history');
    await go('/s/wallet');
    await screenshot('student-sandbox-wallet');

    // ---------- student: route change (scenario 5) ----------
    console.log('\nRoute change (scenario 5)');
    await go('/s/route');
    const target = await evaluate("(function(){ const a=TF.ui.app; const e=a.catalog.enrollment(a.currentUser.id); const r=a.catalog.routes().filter(x=>x.fee>a.catalog.route(e.routeId).fee).sort((x,y)=>y.fee-x.fee)[0]; return r ? r.id : null; })()");
    check(!!target, 'a dearer route exists');
    await setValue('#rcroute', target);
    await sleep(150);
    await click('form[data-form=rc-quote] [type=submit]');
    await waitFor("document.querySelector('[data-act=rc-confirm]')", 4000, 'route change quote');
    await screenshot('student-route-change-quote');
    await click('[data-act=rc-confirm]');
    await waitFor("location.hash.startsWith('#/s/pay/')", 5000, 'pay difference page');
    await evaluate("document.querySelector('[data-act=method][data-m=wallet]').click(); true");
    await sleep(200);
    await setValue('#wo', '123456');
    await click('#paybtn');
    await waitFor("location.hash.startsWith('#/s/receipt/')", 8000, 'route change receipt');
    await go('/s/pass');
    check(/revoked/i.test(await text()) && /replaced after a route change/.test(await text()), 'old pass shown as revoked (route change)');
    await screenshot('student-pass-after-route-change');
    await logout();

    // ---------- student: timeout after debit (scenario 3) + double click (scenario 4) ----------
    console.log('\nTimeout after debit (scenario 3) and double click (scenario 4)');
    await login('student', '24K-0016', 'Student@123');
    await screenshot('student-dashboard-unpaid');
    await go('/s/pay');
    await click('[data-act=quote]');
    await waitFor("document.querySelector('form[data-form=pay]')", 5000);
    await setValue('#cn', '4242 4242 4242 4242'); await setValue('#ce', '12/30'); await setValue('#cc', '123');
    await setValue('#scn', 'timeout_after_debit');
    await click('[data-act=double-pay]');
    await waitFor("document.body.innerText.includes('Waiting for confirmation')", 10000, 'pending panel');
    const pays = await evaluate("TF.ui.app.payments.forStudent(TF.ui.app.currentUser.id).length");
    check(pays === 1, 'double click created exactly one payment');
    check(await evaluate("TF.ui.app.passes.activePass(TF.ui.app.currentUser.id) === null"), 'no pass while awaiting confirmation');
    await screenshot('student-payment-pending');
    await waitFor("TF.ui.app.payments.forStudent(TF.ui.app.currentUser.id)[0].status === 'succeeded'", 40000, 'bank confirmation via webhook');
    check(await evaluate("TF.ui.app.gateway.charges(TF.ui.app.currentUser.id).length === 1"), 'gateway charged exactly once');
    await sleep(2500);
    await go('/s/history');
    await screenshot('student-history-after-timeout');
    await logout();

    // ---------- office ----------
    console.log('\nTransport office');
    await login('office', 'admin', 'Admin@123');
    await screenshot('office-dashboard');
    await go('/o/payments');
    await click('[data-act=verify-all]');
    await waitFor("[...document.querySelectorAll('.toast')].some(t => /^Verified \\d+ payment/.test(t.innerText))", 15000, 'verify all');
    check(await evaluate("TF.ui.app.db.all('payments').filter(p => p.status === 'succeeded' && !p.verifiedAt).length === 0"), 'all paid payments verified against the gateway');
    await sleep(500);
    await screenshot('office-payments');
    await go('/o/refunds');
    await screenshot('office-refunds');
    await go('/o/roster');
    await screenshot('office-route-list');
    await go('/o/reports');
    await screenshot('office-semester-report');
    await go('/o/routes');
    await screenshot('office-routes');
    const rid = await evaluate('TF.ui.app.catalog.routes()[0].id');
    await go('/o/routes/' + rid);
    await click('[data-act=edit]');
    await waitFor("document.querySelector('.modal input[name=fee]')", 3000);
    await evaluate("(function(){ const f=document.querySelector('.modal input[name=fee]'); f.value=String(Number(f.value)+1000); document.querySelector('.modal [type=submit]').click(); return true; })()");
    await waitFor("!document.querySelector('.modal-back')", 3000, 'fee saved');
    check((await text()).includes('Fee change history'), 'fee change recorded');
    await screenshot('office-route-edit');
    await go('/o/settings');
    await screenshot('office-settings');
    await go('/o/violations');
    await screenshot('office-violations');
    await go('/o/audit');
    await screenshot('office-audit-log');
    await logout();

    // ---------- bus staff (scenario 6) ----------
    console.log('\nBus staff (scenario 6)');
    await login('staff', 'staff01', 'Staff@123');
    const validId = await evaluate("(function(){ const a=TF.ui.app; const b=a.catalog.bus(document.getElementById('bus').value); const p=a.db.all('passes').find(p=>p.status==='active'&&p.routeId===b.routeId); return p&&p.id; })()");
    await setValue('#demo', validId); await click('[data-act=load]'); await click('form[data-form=scan] [type=submit]');
    await waitFor("document.querySelector('.scan-result')", 3000);
    check((await text()).includes('Valid pass'), 'valid pass accepted');
    await screenshot('staff-valid-pass');
    await click('[data-act=tamper]'); await click('form[data-form=scan] [type=submit]');
    await sleep(300);
    check((await text()).includes('Fake or altered pass'), 'forged pass rejected');
    await screenshot('staff-forged-pass');
    const revokedId = await evaluate("(TF.ui.app.db.all('passes').find(p=>p.status==='revoked')||{}).id");
    await setValue('#demo', revokedId); await click('[data-act=load]'); await click('form[data-form=scan] [type=submit]');
    await sleep(300);
    check((await text()).includes('no longer valid'), 'revoked pass rejected');
    const wrongId = await evaluate("(function(){ const a=TF.ui.app; const b=a.catalog.bus(document.getElementById('bus').value); const p=a.db.all('passes').find(p=>p.status==='active'&&p.routeId!==b.routeId); return p&&p.id; })()");
    await setValue('#demo', wrongId); await click('[data-act=load]'); await click('form[data-form=scan] [type=submit]');
    await sleep(300);
    check((await text()).includes('Wrong route'), 'other-route pass rejected');
    await screenshot('staff-wrong-route');
    await click('.scan-result + .actions a');
    await waitFor("location.hash.startsWith('#/b/report')", 3000);
    await click('form[data-form=report] [type=submit]');
    await waitFor("location.hash === '#/b/log'", 3000, 'report sent');
    await screenshot('staff-reports');
    await logout();

    // ---------- login security (scenario 7) ----------
    console.log('\nLogin security (scenario 7)');
    for (let i = 0; i < 5; i++) {
      await evaluate(`document.getElementById('lid').value='99K-9999'; document.getElementById('lpw').value='wrong${i}'; document.querySelector('form[data-form=login] [type=submit]').click(); true`);
      await sleep(150);
    }
    const msg = await evaluate("document.querySelector('.form-error').innerText");
    check(/Too many failed attempts/.test(msg), 'repeated failures are locked: "' + msg + '"');
    await screenshot('login-locked');

    // ---------- automated tests & load test pages ----------
    console.log('\nIn-browser test suite');
    await go('/dev/tests');
    await click('[data-act=run]');
    await waitFor("document.body.innerText.includes('tests passed')", 60000, 'test run');
    const summary = await evaluate("document.querySelector('.notice h3').innerText");
    check(/^(\d+) \/ \1 tests passed/.test(summary), summary);
    await screenshot('automated-tests');
    await go('/dev/load');
    await click('form[data-form=load] [type=submit]');
    await waitFor("document.body.innerText.includes('payments succeeded')", 60000, 'load test');
    const load = await evaluate("document.querySelector('.notice h3').innerText");
    check(/200 \/ 200 payments succeeded · 0 double charges/.test(load), load);
    await screenshot('load-test');

    if (errors.length) throw new Error('JavaScript errors during the run:\n  ' + errors.join('\n  '));
    console.log('\nAll end-to-end checks passed with no JavaScript errors. Screenshots: docs/screenshots/');
  } finally {
    try { ws && ws.close(); } catch (e) { /* ignore */ }
    proc.kill();
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* browser may still hold files */ }
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('\nE2E FAILED: ' + e.message);
  if (errors.length) console.error('JS errors:\n  ' + errors.join('\n  '));
  process.exit(1);
});
