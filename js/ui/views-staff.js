/* views-staff.js — bus staff: check passes on the bus, report riders without a valid pass. */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;
  const U = TF.util;
  const esc = U.esc;

  const BUS_KEY = 'tfps.staffBus';
  function currentBus(app, user) {
    const saved = sessionStorage.getItem(BUS_KEY);
    if (saved && app.catalog.bus(saved)) return saved;
    return user.busId || (app.catalog.buses()[0] || {}).id;
  }

  function busPicker(app, busId) {
    return '<div class="field"><label for="bus">I am checking passes on</label><select id="bus" data-change="bus">'
      + app.catalog.buses().map((b) => '<option value="' + b.id + '"' + (b.id === busId ? ' selected' : '') + '>' + esc(b.number + ' — ' + UI.routeLabel(b.routeId)) + '</option>').join('') + '</select></div>';
  }

  UI.register('/b/scan', {
    role: 'staff', title: 'Check pass', nav: 'Check a pass', navOrder: 1,
    render(ctx) {
      const { app, user } = ctx;
      const busId = currentBus(app, user);
      const last = UI.state.scanResult;
      const passes = app.db.all('passes').slice().sort((a, b) => a.rollNo.localeCompare(b.rollNo) || b.issuedAt - a.issuedAt);
      let result = '';
      if (last) {
        const r = last.result;
        result = '<div class="scan-result ' + (r.valid ? 'ok' : 'bad') + '" role="status"><span class="big">' + (r.valid ? '✓' : '✗') + '</span><h2>' + esc(r.title) + '</h2><p style="font-size:1.05rem">' + esc(r.reason) + '</p>'
          + (r.student ? '<p class="mb-0"><strong>' + esc(r.student.name) + '</strong> · ' + esc(r.student.rollNo) + (r.pass ? ' · pass ' + esc(r.pass.serial) : '') + '</p>' : '')
          + '<p class="small mb-0" style="opacity:.85">Checked ' + U.fmtDateTime(last.at) + ' on bus ' + esc((app.catalog.bus(last.busId) || {}).number || '') + '</p></div>'
          + (r.valid ? '' : '<div class="actions mt"><a class="btn btn-danger" href="#/b/report?reason=' + encodeURIComponent(r.code === 'NO_BUS' ? 'OTHER' : ({ FORGED: 'FORGED', INVALID: 'FORGED', UNKNOWN: 'FORGED', EXPIRED: 'EXPIRED', REVOKED: 'REVOKED', WRONG_ROUTE: 'WRONG_ROUTE' })[r.code] || 'OTHER') + (r.student ? '&roll=' + encodeURIComponent(r.student.rollNo) : '') + '">Report this rider</a></div>');
      }
      return '<div class="page-head"><div><h1>Check a bus pass</h1><p>Scan or paste the pass code from the student\'s phone. The system checks the signature, semester, expiry and route.</p></div></div>'
        + '<div class="split"><div class="card"><form data-form="scan" novalidate><div class="form-error" role="alert"></div>' + busPicker(app, busId)
        + '<div class="field"><label for="code">Pass code</label><textarea id="code" name="code" rows="3" placeholder="TFP1.…" spellcheck="false" style="font-family:var(--mono);font-size:.8rem"></textarea><div class="hint">In a real deployment a phone camera reads the QR on the pass; here you paste the code (students can copy it from their pass page).</div></div>'
        + '<button class="btn btn-lg btn-block" type="submit">Check pass</button></form>'
        + '<div class="sandbox"><label for="demo">Demo helper: load a pass from the records</label><div class="inline-form"><select id="demo" style="flex:1">'
        + passes.map((p) => '<option value="' + p.id + '">' + esc(p.rollNo + ' · ' + p.serial + ' · ' + ((app.catalog.route(p.routeId) || {}).code || '') + ' · ' + (p.status === 'active' ? (app.now() > p.validTo ? 'expired' : 'active') : p.status)) + '</option>').join('')
        + '</select><button type="button" class="btn btn-sec" data-act="load">Load</button><button type="button" class="btn btn-sec" data-act="tamper" title="Load the selected pass but change its route inside the code (a forgery)">Load forged copy</button></div><div class="hint">Simulation only — lets you try valid, revoked, expired, wrong-route and forged passes.</div></div></div>'
        + '<div>' + (result || '<div class="card muted center" style="padding:3rem 1rem">The result appears here.</div>') + '</div></div>';
    },
    mount(root) { const c = root.querySelector('#code'); if (c) c.focus(); },
    changes: {
      bus(el) { sessionStorage.setItem(BUS_KEY, el.value); UI.state.scanResult = null; UI.render(); UI.toast('Now checking passes on ' + UI.app.catalog.bus(el.value).number + '.', 'ok'); },
    },
    actions: {
      load() {
        const p = UI.app.db.get('passes', document.getElementById('demo').value);
        if (p) document.getElementById('code').value = p.token;
      },
      tamper() {
        const app = UI.app;
        const p = app.db.get('passes', document.getElementById('demo').value);
        if (!p) return;
        const [, payload, sig] = p.token.split('.');
        const data = JSON.parse(U.b64urlDecode(payload));
        const bus = app.catalog.bus(document.getElementById('bus').value);
        const other = app.catalog.routes(true).find((r) => r.id !== data.rt);
        data.rt = bus && bus.routeId !== data.rt ? bus.routeId : (other ? other.id : data.rt);
        data.vt = data.vt + 365 * U.DAY_MS;
        document.getElementById('code').value = 'TFP1.' + U.b64urlEncode(JSON.stringify(data)) + '.' + sig;
        UI.toast('Loaded a copy with the route and expiry edited (signature unchanged).', 'warn');
      },
    },
    forms: {
      scan(data, form, ctx) {
        const busId = document.getElementById('bus').value;
        if (!data.code.trim()) throw new TF.AppError('VALIDATION', 'Paste or scan a pass code first.');
        const result = ctx.app.passes.validate(data.code, busId, ctx.user.id);
        UI.state.scanResult = { result, busId, at: ctx.app.now() };
        UI.render();
      },
    },
  });

  UI.register('/b/report', {
    role: 'staff', title: 'Report rider', nav: 'Report a rider', navOrder: 2,
    render(ctx) {
      const { app, user, query } = ctx;
      const busId = currentBus(app, user);
      const reasons = app.passes.VIOLATION_REASONS;
      return '<div class="page-head"><div><h1>Report a student without a valid pass</h1><p>The report goes to the transport office.</p></div></div>'
        + '<div class="card" style="max-width:640px"><form data-form="report" novalidate><div class="form-error" role="alert"></div>'
        + '<div class="field"><label for="rb">Bus</label><select id="rb" name="busId">' + app.catalog.buses().map((b) => '<option value="' + b.id + '"' + (b.id === busId ? ' selected' : '') + '>' + esc(b.number + ' — ' + UI.routeLabel(b.routeId)) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="rr">Reason</label><select id="rr" name="reason">' + Object.entries(reasons).map(([k, l]) => '<option value="' + k + '"' + (query.reason === k ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></div>'
        + '<div class="field"><label for="rn">Student roll number (if known)</label><input id="rn" name="rollNo" placeholder="24K-1234" value="' + esc(query.roll || '') + '"></div>'
        + '<div class="field"><label for="rd">Description (required if no roll number)</label><input id="rd" name="description" placeholder="e.g. boarded at Johar Mor, blue jacket"></div>'
        + '<div class="field"><label for="rt">Notes</label><textarea id="rt" name="notes" placeholder="What happened?"></textarea></div>'
        + '<button class="btn btn-danger" type="submit">Send report</button></form></div>';
    },
    forms: {
      report(data, form, ctx) {
        const v = ctx.app.passes.reportViolation(data);
        UI.toast('Report ' + v.no + ' sent to the transport office.', 'ok');
        UI.go('/b/log');
      },
    },
  });

  UI.register('/b/log', {
    role: 'staff', title: 'My activity', nav: 'My checks & reports', navOrder: 3, live: true,
    render(ctx) {
      const { app, user } = ctx;
      const scans = app.db.filter('scans', (s) => s.staffId === user.id).slice().reverse().slice(0, 100);
      const reports = app.db.filter('violations', (v) => v.staffId === user.id).slice().reverse();
      return '<div class="page-head"><div><h1>My checks &amp; reports</h1></div></div>'
        + '<div class="card"><h2>Reports I sent</h2>' + UI.table([
          { label: 'Report', html: (v) => esc(v.no) }, { label: 'When', html: (v) => U.fmtDateTime(v.at) }, { label: 'Bus', html: (v) => esc((app.catalog.bus(v.busId) || {}).number || '') },
          { label: 'Student', html: (v) => esc(v.rollNo || v.description) }, { label: 'Reason', html: (v) => esc(app.passes.VIOLATION_REASONS[v.reason]) }, { label: 'Status', html: (v) => UI.badge(v.status) },
        ], reports, 'No reports yet.') + '</div>'
        + '<div class="card"><h2>Recent pass checks</h2>' + UI.table([
          { label: 'When', html: (s) => U.fmtDateTime(s.at) }, { label: 'Bus', html: (s) => esc((app.catalog.bus(s.busId) || {}).number || '') },
          { label: 'Student', html: (s) => esc(s.rollNo || '—') }, { label: 'Result', html: (s) => UI.badge(s.valid ? 'VALID' : 'failed', s.code) }, { label: 'Reason', html: (s) => '<span class="small">' + esc(s.reason) + '</span>' },
        ], scans, 'No checks yet.') + '</div>';
    },
  });
})();
