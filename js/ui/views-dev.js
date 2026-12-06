/* views-dev.js — automated test runner and load test (evidence for the test report). */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;
  const U = TF.util;
  const esc = U.esc;

  const back = () => '<p class="no-print"><a href="#/login">← Back to the system</a></p>';

  UI.register('/dev/tests', {
    role: 'public', wide: true, title: 'Automated tests',
    render() {
      const res = UI.state.testResults;
      const list = TF.tests.list;
      const passed = res ? res.filter((r) => r.pass).length : 0;
      return '<div style="max-width:1200px;margin:0 auto;padding:1.5rem">' + back()
        + '<div class="page-head"><div><h1>Automated test suite</h1><p>' + list.length + ' test cases covering all 9 scenarios of Section 4. Each test runs on a fresh in-memory copy of the system with a controllable clock, so your real data is never touched.</p></div>'
        + '<div class="actions no-print"><button class="btn btn-lg" data-act="run" id="runbtn">Run all tests</button>' + (res ? '<button class="btn btn-sec" data-act="csv">Export CSV</button><button class="btn btn-sec" data-act="print">Print</button>' : '') + '</div></div>'
        + '<div class="progress mb no-print"><span id="tprog" style="width:' + (res ? 100 : 0) + '%"></span></div>'
        + (res ? '<div class="notice ' + (passed === res.length ? 'n-ok' : 'n-bad') + '"><h3>' + passed + ' / ' + res.length + ' tests passed</h3><p class="mb-0">Run at ' + U.fmtDateTime(Date.now()) + ' in ' + esc(navigator.userAgent.split(') ').pop()) + '</p></div>' : '')
        + '<div class="card">' + UI.table([
          { label: 'ID', html: (t) => '<strong>' + esc(t.id) + '</strong>' },
          { label: 'Scenario', html: (t) => t.scenario ? 'S' + t.scenario : 'extra' },
          { label: 'Test case', html: (t) => esc(t.title) },
          { label: 'Expected result', html: (t) => '<span class="small">' + esc(t.expected) + '</span>' },
          { label: 'Actual result', html: (t) => { const r = res && res.find((x) => x.id === t.id); return r ? '<span class="small">' + esc(r.actual) + '</span>' : '<span class="muted small">not run</span>'; } },
          { label: 'Result', html: (t) => { const r = res && res.find((x) => x.id === t.id); return r ? (r.pass ? '<span class="pass-mark">PASS</span>' : '<span class="fail-mark">FAIL</span>') + '<br><span class="small muted">' + r.ms + ' ms</span>' : '—'; } },
        ], list) + '</div></div>';
    },
    actions: {
      async run(el) {
        el.innerHTML = '<span class="spinner"></span> Running…';
        const bar = document.getElementById('tprog');
        UI.state.testResults = await TF.tests.runAll((r, i, n) => { if (bar) bar.style.width = Math.round((i / n) * 100) + '%'; });
        UI.render();
        const failed = UI.state.testResults.filter((r) => !r.pass).length;
        UI.toast(failed ? failed + ' test(s) failed.' : 'All tests passed.', failed ? 'error' : 'ok');
      },
      csv() {
        UI.download('test-results.csv', U.toCSV(UI.state.testResults, [
          { label: 'ID', value: 'id' }, { label: 'Scenario', value: (r) => r.scenario || 'extra' }, { label: 'Test case', value: 'title' },
          { label: 'Expected', value: 'expected' }, { label: 'Actual', value: 'actual' }, { label: 'Result', value: (r) => (r.pass ? 'PASS' : 'FAIL') }, { label: 'Time ms', value: 'ms' },
        ]));
      },
      print() { window.print(); },
    },
  });

  UI.register('/dev/load', {
    role: 'public', wide: true, title: 'Load test',
    render() {
      const r = UI.state.loadResult;
      const o = UI.state.loadOpts || { students: 200, arrivalWindowMs: 3000, latencyMin: 50, latencyMax: 300, timeoutRate: 0 };
      let out = '';
      if (r) {
        const maxBin = Math.max(1, ...r.histogram.map((b) => b.count));
        out = '<div class="notice ' + (r.succeeded === r.students && r.doubleCharges === 0 ? 'n-ok' : 'n-warn') + '"><h3>' + r.succeeded + ' / ' + r.students + ' payments succeeded · ' + r.doubleCharges + ' double charges</h3><p class="mb-0">Collected ' + U.money(r.collected) + ' (expected ' + U.money(r.expectedTotal) + '). Wall time ' + (r.wallMs / 1000).toFixed(2) + ' s.</p></div>'
          + '<div class="grid grid-4 mb"><div class="stat"><div class="label">Average response</div><div class="value">' + r.avg + ' ms</div></div><div class="stat"><div class="label">Median (p50)</div><div class="value">' + r.p50 + ' ms</div></div>'
          + '<div class="stat ' + (r.p95 < 2000 ? 'ok' : 'bad') + '"><div class="label">95th percentile</div><div class="value">' + r.p95 + ' ms</div><div class="sub">target &lt; 2000 ms</div></div><div class="stat"><div class="label">Slowest</div><div class="value">' + r.max + ' ms</div><div class="sub">p99 ' + r.p99 + ' ms</div></div>'
          + '<div class="stat"><div class="label">Throughput</div><div class="value">' + r.throughput + '/s</div></div><div class="stat"><div class="label">Gateway charges</div><div class="value">' + r.gatewayCharges + '</div></div>'
          + '<div class="stat"><div class="label">Failed</div><div class="value">' + r.failed + '</div></div><div class="stat"><div class="label">UI freeze (max lag)</div><div class="value">' + r.maxEventLoopLagMs + ' ms</div><div class="sub">event-loop delay</div></div></div>'
          + '<div class="card"><h2>Response-time distribution</h2><div class="hbars">' + r.histogram.map((b) => '<div class="hb"><span>' + b.from + '–' + b.to + ' ms</span><div class="bar"><span style="width:' + Math.round((b.count / maxBin) * 100) + '%"></span></div><span class="right">' + b.count + ' payments</span></div>').join('') + '</div>'
          + '<p class="small muted mt">Response time = from the moment a student presses Pay until the system answers (quote + payment record + simulated gateway round trip of ' + r.latency[0] + '–' + r.latency[1] + ' ms each way + receipt and pass). The 200 arrivals are compressed from one hour into the arrival window so the system sees a worse peak than the real first hour.</p></div>';
      }
      return '<div style="max-width:1100px;margin:0 auto;padding:1.5rem">' + back()
        + '<div class="page-head"><div><h1>Load test — scenario 9</h1><p>Simulates many students paying at the start of the semester on a separate in-memory copy of the system, and measures response times.</p></div></div>'
        + '<div class="card mb no-print"><form data-form="load" class="row" novalidate><div class="form-error" role="alert" style="grid-column:1/-1"></div>'
        + '<div class="field"><label for="ln">Students</label><input id="ln" name="students" type="number" min="10" max="1000" value="' + o.students + '"></div>'
        + '<div class="field"><label for="lw">Arrival window (ms)</label><input id="lw" name="arrivalWindowMs" type="number" min="0" max="60000" value="' + o.arrivalWindowMs + '"></div>'
        + '<div class="field"><label for="l1">Gateway latency min (ms)</label><input id="l1" name="latencyMin" type="number" min="0" max="5000" value="' + o.latencyMin + '"></div>'
        + '<div class="field"><label for="l2">Gateway latency max (ms)</label><input id="l2" name="latencyMax" type="number" min="0" max="5000" value="' + o.latencyMax + '"></div>'
        + '<div class="field"><label for="lt">Timeouts (%)</label><input id="lt" name="timeoutRate" type="number" min="0" max="50" value="' + Math.round(o.timeoutRate * 100) + '"></div>'
        + '<div class="field" style="align-self:end"><button class="btn btn-block" type="submit">Run load test</button></div></form>'
        + '<div class="progress mt-s"><span id="lprog"></span></div></div>' + out + '</div>';
    },
    forms: {
      async load(data, form, ctx, btn) {
        const o = {
          students: Math.round(Number(data.students)), arrivalWindowMs: Math.round(Number(data.arrivalWindowMs)),
          latencyMin: Math.round(Number(data.latencyMin)), latencyMax: Math.round(Number(data.latencyMax)), timeoutRate: Number(data.timeoutRate) / 100,
        };
        if (!(o.students >= 10 && o.students <= 1000)) throw new TF.AppError('VALIDATION', 'Students: 10–1000.');
        if (!(o.latencyMin >= 0 && o.latencyMax >= o.latencyMin && o.latencyMax <= 5000)) throw new TF.AppError('VALIDATION', 'Latency: 0–5000 ms and min ≤ max.');
        if (!(o.arrivalWindowMs >= 0 && o.arrivalWindowMs <= 60000)) throw new TF.AppError('VALIDATION', 'Arrival window: 0–60000 ms.');
        if (!(o.timeoutRate >= 0 && o.timeoutRate <= 0.5)) throw new TF.AppError('VALIDATION', 'Timeouts: 0–50%.');
        UI.state.loadOpts = o;
        btn.innerHTML = '<span class="spinner"></span> Running…';
        const bar = document.getElementById('lprog');
        UI.state.loadResult = await TF.runLoadTest(Object.assign({ onProgress: (d, n) => { if (bar) bar.style.width = Math.round((d / n) * 100) + '%'; } }, o));
        UI.render();
      },
    },
  });
})();
