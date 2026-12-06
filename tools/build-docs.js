#!/usr/bin/env node
/*
 * Builds the SDLC documents D1–D7 as PDF from docs/src/*.html using headless Chrome/Edge.
 *     node tools/build-docs.js            → docs/D1_Project_Plan.pdf … docs/D7_Maintenance_Plan.pdf
 *     node tools/build-docs.js D3 D5      → only those documents
 *     node tools/build-docs.js --png DIR  → also save page images (for proofreading) into DIR
 * Edit docs/src/meta.js (your name, roll number, links) before building the final version.
 * D5 runs the real automated tests and load test while it is being built.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const DOCS = [
  ['D1', 'D1-project-plan.html', 'D1_Project_Plan.pdf', 'Project Plan'],
  ['D2', 'D2-srs.html', 'D2_Software_Requirements_Specification.pdf', 'Software Requirements Specification'],
  ['D3', 'D3-design.html', 'D3_Design_Document.pdf', 'Design Document'],
  ['D4', 'D4-code-readme.html', 'D4_Code_and_README.pdf', 'Code & README'],
  ['D5', 'D5-test-report.html', 'D5_Test_Report.pdf', 'Test Report'],
  ['D6', 'D6-deployment-user-guide.html', 'D6_Deployment_and_User_Guide.pdf', 'Deployment & User Guide'],
  ['D7', 'D7-maintenance-plan.html', 'D7_Maintenance_Plan.pdf', 'Maintenance Plan'],
];
const args = process.argv.slice(2);
const pngIdx = args.indexOf('--png');
const pngDir = pngIdx >= 0 ? args[pngIdx + 1] : null;
const only = args.filter((a, i) => /^D\d$/i.test(a) && i !== pngIdx + 1).map((a) => a.toUpperCase());

const browserPath = [process.env.BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  .filter(Boolean).find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Chrome or Edge not found. Set BROWSER=path\\to\\chrome.exe'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const pageErrors = [];
function send(method, params) {
  const i = ++id;
  ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  return new Promise((resolve, reject) => pending.set(i, { resolve, reject, method }));
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
}

async function main() {
  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tfps-docs-'));
  const proc = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  try {
    let page;
    for (let i = 0; i < 60 && !page; i++) {
      try { page = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find((t) => t.type === 'page'); } catch (e) { /* starting */ }
      if (!page) await sleep(200);
    }
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(p.method + ': ' + m.error.message)) : p.resolve(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
      else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') pageErrors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
    };
    await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
    for (const [code, src, out, title] of DOCS) {
      if (only.length && !only.includes(code)) continue;
      pageErrors.length = 0;
      const url = 'file:///' + path.join(root, 'docs', 'src', src).replace(/\\/g, '/');
      await send('Page.navigate', { url });
      const t0 = Date.now();
      while (!(await evaluate('window.__docReady === true').catch(() => false))) {
        if (pageErrors.length) throw new Error(code + ': errors in page:\n  ' + pageErrors.join('\n  '));
        if (Date.now() - t0 > 180000) throw new Error(code + ': timed out waiting for the document to finish');
        await sleep(200);
      }
      const docErr = await evaluate('window.__docError || null');
      if (docErr) throw new Error(code + ': ' + docErr);
      if (pageErrors.length) throw new Error(code + ': errors in page:\n  ' + pageErrors.join('\n  '));
      await sleep(300);
      const pdf = await send('Page.printToPDF', {
        printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="font-size:7.5px;width:100%;padding:0 16mm;color:#5c6e6b;font-family:Segoe UI,Arial;display:flex;justify-content:space-between"><span>' + code + ' ' + title.replace(/&/g, '&amp;') + ' · Campus Transport Fee Payment System</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
      });
      const file = path.join(root, 'docs', out);
      fs.writeFileSync(file, Buffer.from(pdf.data, 'base64'));
      const pages = (Buffer.from(pdf.data, 'base64').toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
      console.log('✓ ' + path.relative(root, file) + '  (' + pages + ' pages)');
      if (pngDir) {
        fs.mkdirSync(pngDir, { recursive: true });
        await send('Emulation.setDeviceMetricsOverride', { width: 794, height: 1123, deviceScaleFactor: 1, mobile: false });
        await send('Emulation.setEmulatedMedia', { media: 'print' });
        await sleep(300);
        const height = await evaluate('document.documentElement.scrollHeight');
        for (let y = 0, n = 1; y < height; y += 1400, n++) {
          const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width: 794, height: Math.min(1400, height - y), scale: 1 } });
          fs.writeFileSync(path.join(pngDir, code + '-' + String(n).padStart(2, '0') + '.png'), Buffer.from(shot.data, 'base64'));
        }
        await send('Emulation.clearDeviceMetricsOverride');
        await send('Emulation.setEmulatedMedia', { media: '' });
      }
    }
  } finally {
    try { ws && ws.close(); } catch (e) { /* ignore */ }
    proc.kill();
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('Build failed: ' + e.message); process.exit(1); });
