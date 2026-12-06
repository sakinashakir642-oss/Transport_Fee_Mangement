/* views-student.js — everything a student sees. */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;
  const U = TF.util;
  const esc = U.esc;
  const money = U.money;

  function state(app, user) {
    const s = app.catalog.settings();
    const enr = app.catalog.enrollment(user.id);
    const pays = app.payments.forStudent(user.id);
    return {
      s, enr, pays,
      pass: app.passes.activePass(user.id),
      inflight: pays.find((p) => app.payments.IN_FLIGHT.includes(p.status)),
      pendingChange: app.changes.pending(user.id),
      preview: enr && enr.status === 'unpaid' ? app.catalog.feePreview(user.id) : null,
    };
  }

  function steps(st) {
    const s1 = !!st.enr, s2 = st.enr && st.enr.status === 'active', s3 = !!st.pass;
    const cls = (done, now) => 'step' + (done ? ' done' : now ? ' now' : '');
    return '<div class="steps">'
      + '<div class="' + cls(s1, !s1) + '"><span class="dot">' + (s1 ? '✓' : '1') + '</span>Choose route &amp; stop</div>'
      + '<div class="' + cls(s2, s1 && !s2) + '"><span class="dot">' + (s2 ? '✓' : '2') + '</span>Pay transport fee</div>'
      + '<div class="' + cls(s3, s2 && !s3) + '"><span class="dot">' + (s3 ? '✓' : '3') + '</span>Get e-receipt &amp; bus pass</div></div>';
  }

  function passCard(app, p, opts) {
    opts = opts || {};
    const on = p.status === 'active' && app.now() <= p.validTo;
    const r = app.catalog.route(p.routeId);
    return '<div class="pass' + (on ? '' : ' revoked') + '">'
      + '<div class="pass-top"><div><div class="t1">FAST-NUCES Karachi · Point Bus Pass</div><div class="t2">' + esc(r ? r.code + ' · ' + r.name : '') + '</div></div>'
      + '<span class="pass-status ' + (on ? 'on' : 'off') + '">' + (on ? 'VALID' : p.status === 'revoked' ? 'REVOKED' : 'EXPIRED') + '</span></div>'
      + '<div class="pass-body"><div><div class="name">' + esc(p.name) + '</div><div class="mono">' + esc(p.rollNo) + '</div>'
      + '<dl class="kv mt-s small"><dt>Pickup</dt><dd>' + esc(UI.stopLabel(p.routeId, p.stopId)) + '</dd>'
      + '<dt>Semester</dt><dd>' + esc(p.semester) + '</dd><dt>Valid until</dt><dd>' + U.fmtDate(p.validTo) + '</dd>'
      + '<dt>Serial</dt><dd class="mono">' + esc(p.serial) + '</dd></dl></div>'
      + '<div>' + UI.codeVisual(p.token, opts.small ? 96 : 130) + '</div></div>'
      + (opts.small ? '' : '<div class="pass-code"><strong>Pass code:</strong> ' + esc(p.token) + '</div>')
      + '</div>';
  }
  UI.passCard = passCard;

  /* ------------------------------ dashboard ------------------------------ */
  UI.register('/s/home', {
    role: 'student', title: 'Dashboard', nav: 'Dashboard', navOrder: 1, live: true,
    render(ctx) {
      const { app, user } = ctx;
      const st = state(app, user);
      const s = st.s;
      let main = '';
      if (st.inflight) {
        main += '<div class="notice n-warn"><h3><span class="spinner"></span> Payment awaiting bank confirmation</h3><p>Payment ' + esc(st.inflight.no) + ' of ' + money(st.inflight.amount) + ' is being confirmed with the payment service. You will not be charged twice. <a href="#/s/pay' + (st.inflight.invoiceType === 'route_change' ? '/' + st.inflight.invoiceId : '') + '">View status</a></p></div>';
      }
      if (!st.enr) {
        main += '<div class="card"><h2>Start here: choose your route</h2><p>Select the bus route and pickup stop you will use this semester. Your fee and due date will be shown next.</p><a class="btn" href="#/s/route">Choose route</a></div>';
      } else if (st.enr.status === 'refunded') {
        main += '<div class="notice n-info"><h3>Transport cancelled</h3><p>Your transport for ' + esc(s.semesterName) + ' was cancelled and refunded by the transport office. To use the bus again, choose a route and pay.</p><a class="btn btn-sm" href="#/s/route">Choose route</a></div>';
      } else if (st.enr.status === 'unpaid' && st.preview) {
        const p = st.preview;
        const dueTs = U.endOfDay(s.dueDate);
        main += '<div class="card"><div class="card-head"><h2>Transport fee — ' + esc(s.semesterName) + '</h2>' + UI.badge('unpaid') + '</div>'
          + '<table class="bill"><tr><td>Route fee (' + esc(p.route.code + ' · ' + p.route.name) + ')</td><td class="num">' + money(p.baseFee) + '</td></tr>'
          + '<tr><td>Late fee' + (p.daysLate ? ' (' + p.daysLate + ' day' + (p.daysLate > 1 ? 's' : '') + ' late)' : '') + '</td><td class="num">' + money(p.lateFee) + '</td></tr>'
          + '<tr class="total"><td>Total if paid now</td><td class="num">' + money(p.total) + '</td></tr></table>'
          + (p.isLate ? '<div class="notice n-bad mt"><strong>The due date (' + U.fmtDate(s.dueDate) + ') has passed.</strong> Late fee rule: ' + esc(app.catalog.describeLateRule()) + '</div>'
            : '<p class="mt">Due date: <strong>' + U.fmtDate(s.dueDate) + '</strong> — <span data-countdown="' + dueTs + '"></span> left. After that: ' + esc(app.catalog.describeLateRule()) + '</p>')
          + '<a class="btn btn-lg" href="#/s/pay">Pay ' + money(p.total) + ' now</a></div>';
      } else if (st.enr.status === 'active') {
        main += '<div class="notice n-ok"><h3>✓ Your transport fee is paid</h3><p>Show your digital bus pass to the bus staff when boarding.</p></div>';
        if (st.pass) main += passCard(app, st.pass, { small: true }) + '<div class="actions mt"><a class="btn" href="#/s/pass">Open bus pass</a><a class="btn btn-sec" href="#/s/history">Receipts</a><a class="btn btn-sec" href="#/s/route">Change route</a></div>';
      }
      if (st.pendingChange) {
        const rc = st.pendingChange;
        main += '<div class="notice n-warn mt"><h3>Route change waiting for payment</h3><p>' + esc(UI.routeLabel(rc.fromRouteId)) + ' → ' + esc(UI.routeLabel(rc.toRouteId)) + ': pay the difference of <strong>' + money(rc.difference) + '</strong> to complete it. Until then your current pass stays valid.</p><a class="btn btn-sm" href="#/s/pay/' + esc(rc.invoiceId) + '">Pay difference</a></div>';
      }
      const myViolations = app.db.filter('violations', (v) => v.studentId === user.id);
      const side = '<div class="card"><h3>' + esc(s.semesterName) + '</h3><dl class="kv small">'
        + '<dt>Semester</dt><dd>' + U.fmtDate(s.startDate) + ' – ' + U.fmtDate(s.endDate) + '</dd>'
        + '<dt>Fee due date</dt><dd>' + U.fmtDate(s.dueDate) + '</dd>'
        + '<dt>Late fee rule</dt><dd>' + esc(app.catalog.describeLateRule()) + '</dd>'
        + (st.enr ? '<dt>Your route</dt><dd>' + esc(UI.routeLabel(st.enr.routeId)) + '</dd><dt>Pickup stop</dt><dd>' + esc(UI.stopLabel(st.enr.routeId, st.enr.stopId)) + '</dd>' : '')
        + '</dl></div>'
        + (myViolations.length ? '<div class="card"><h3>Reports from bus staff</h3>' + myViolations.map((v) => '<p class="small">' + UI.badge(v.status) + ' ' + U.fmtDate(v.at) + ' — ' + esc(app.passes.VIOLATION_REASONS[v.reason]) + '</p>').join('') + '</div>' : '');
      return '<div class="page-head"><div><h1>Welcome, ' + esc(user.name.split(' ')[0]) + '</h1><p>' + esc(user.loginId) + ' · ' + esc(s.semesterName) + '</p></div></div>'
        + steps(st) + '<div class="split"><div>' + main + '</div><div class="stack">' + side + '</div></div>';
    },
  });

  /* ------------------------- route selection / change -------------------- */
  UI.register('/s/route', {
    role: 'student', title: 'My route', nav: 'My route', navOrder: 2,
    render(ctx) {
      const { app, user } = ctx;
      const st = state(app, user);
      if (st.enr && st.enr.status === 'active') return changeView(app, user, st);
      const routes = app.catalog.routes();
      const sel = st.enr || {};
      const locked = !!st.inflight;
      return '<div class="page-head"><div><h1>Choose your route</h1><p>Pick the route and the stop where you will board. Fees are per semester (' + esc(st.s.semesterName) + ').</p></div></div>'
        + (locked ? '<div class="notice n-warn">A payment is being confirmed — you can change your route after it is settled.</div>' : '')
        + '<form data-form="select-route"><div class="form-error" role="alert"></div><div class="route-cards">'
        + routes.map((r) => '<div class="route-card' + (sel.routeId === r.id ? ' selected' : '') + '" data-act="pick-route" data-route="' + r.id + '">'
          + '<div class="card-head mb-0"><h3>' + esc(r.code + ' · ' + r.name) + '</h3></div><div class="fee">' + money(r.fee) + '</div>'
          + '<div class="small muted">' + esc(r.description || '') + '</div><ul class="stops">'
          + r.stops.map((s) => '<li><input type="radio" name="stop" id="st_' + s.id + '" value="' + r.id + '|' + s.id + '"' + (sel.stopId === s.id ? ' checked' : '') + (locked ? ' disabled' : '') + '><label for="st_' + s.id + '" style="margin:0;font-weight:500">' + esc(s.name) + ' <span class="muted">' + esc(s.pickupTime || '') + '</span></label></li>').join('')
          + '</ul></div>').join('')
        + '</div><div class="actions mt"><button class="btn btn-lg" type="submit"' + (locked ? ' disabled' : '') + '>Save route &amp; continue</button>'
        + (st.enr ? '<span class="muted small">Current choice: ' + esc(UI.routeLabel(st.enr.routeId)) + ' · ' + esc(UI.stopLabel(st.enr.routeId, st.enr.stopId)) + '</span>' : '') + '</div></form>';
    },
    actions: {
      'pick-route'(el, ctx, e) {
        if (e.target.closest('input,label')) return;
        const first = el.querySelector('input[type=radio]:not(:disabled)');
        if (first && !el.querySelector('input:checked')) first.checked = true;
        document.querySelectorAll('.route-card').forEach((c) => c.classList.toggle('selected', c === el));
      },
      'rc-cancel': async (el, ctx) => {
        if (!(await UI.confirm('Cancel route change?', 'Your current route and pass stay as they are.', 'Cancel request'))) return;
        ctx.app.changes.cancel(ctx.user.id);
        UI.toast('Route change cancelled.', 'ok');
        UI.render();
      },
      'rc-confirm'(el, ctx) {
        const q = UI.state.rcQuote;
        if (!q) return;
        const res = ctx.app.changes.request(ctx.user.id, q.routeId, q.stopId);
        UI.state.rcQuote = null;
        if (res.completed) {
          UI.toast(res.refund ? 'Route changed. A credit of ' + money(res.refund.amount) + ' will be refunded by the transport office.' : 'Route changed. Your new pass is ready.', 'ok');
          UI.go('/s/pass');
        } else {
          UI.toast('Pay the difference to complete the change.', 'warn');
          UI.go('/s/pay/' + res.invoice.id);
        }
      },
      'rc-back'() { UI.state.rcQuote = null; UI.render(); },
    },
    changes: {
      'rc-route'(el) {
        const r = UI.app.catalog.route(el.value);
        const stopSel = document.getElementById('rcstop');
        stopSel.innerHTML = r ? r.stops.map((s) => '<option value="' + s.id + '">' + esc(s.name + (s.pickupTime ? ' (' + s.pickupTime + ')' : '')) + '</option>').join('') : '';
      },
    },
    forms: {
      'select-route'(data, form, ctx) {
        if (!data.stop) throw new TF.AppError('VALIDATION', 'Select a pickup stop on the route you want.');
        const [routeId, stopId] = data.stop.split('|');
        ctx.app.catalog.selectRoute(ctx.user.id, routeId, stopId);
        UI.toast('Route saved.', 'ok');
        UI.go('/s/pay');
      },
      'rc-quote'(data, form, ctx) {
        const q = ctx.app.changes.quote(ctx.user.id, data.routeId, data.stopId);
        UI.state.rcQuote = { routeId: data.routeId, stopId: data.stopId, difference: q.difference };
        UI.render();
      },
    },
  });

  function changeView(app, user, st) {
    const enr = st.enr;
    const routes = app.catalog.routes();
    let html = '<div class="page-head"><div><h1>Change route</h1><p>Your fee is paid. Moving to another route or stop settles the fee difference for the rest of the semester.</p></div></div>'
      + '<div class="card mb"><dl class="kv"><dt>Current route</dt><dd>' + esc(UI.routeLabel(enr.routeId)) + '</dd><dt>Pickup stop</dt><dd>' + esc(UI.stopLabel(enr.routeId, enr.stopId)) + '</dd><dt>Fee you paid for this route</dt><dd>' + money(enr.feeBasis) + '</dd></dl></div>';
    if (st.pendingChange) {
      const rc = st.pendingChange;
      html += '<div class="notice n-warn"><h3>Pending route change ' + esc(rc.no) + '</h3><p>' + esc(UI.routeLabel(rc.fromRouteId)) + ' → ' + esc(UI.routeLabel(rc.toRouteId)) + ' (' + esc(UI.stopLabel(rc.toRouteId, rc.toStopId)) + '). Difference to pay: <strong>' + money(rc.difference) + '</strong>. Your current pass stays valid until you pay.</p>'
        + '<div class="actions"><a class="btn btn-sm" href="#/s/pay/' + esc(rc.invoiceId) + '">Pay difference</a><button class="btn btn-sm btn-sec" data-act="rc-cancel">Cancel request</button></div></div>';
    }
    const q = UI.state.rcQuote;
    if (q) {
      let quote;
      try { quote = app.changes.quote(user.id, q.routeId, q.stopId); } catch (e) { UI.state.rcQuote = null; return html + '<div class="notice n-bad">' + esc(e.message) + '</div>'; }
      html += '<div class="card"><h2>Fee difference</h2>'
        + '<p class="muted">Calculated for the remaining <strong>' + quote.remainingDays + ' of ' + quote.totalDays + '</strong> semester days (from ' + U.fmtDate(quote.effectiveDate) + ').</p>'
        + '<table class="bill"><tr><td>New route ' + esc(quote.toRoute.code) + ': ' + money(quote.newFee) + ' × ' + quote.remainingDays + '/' + quote.totalDays + '</td><td class="num">' + money(quote.charge) + '</td></tr>'
        + '<tr><td>Credit for unused days on ' + esc(quote.fromRoute.code) + ': ' + money(quote.oldFee) + ' × ' + quote.remainingDays + '/' + quote.totalDays + '</td><td class="num">−' + money(quote.credit) + '</td></tr>'
        + '<tr class="total"><td>' + (quote.difference > 0 ? 'You pay' : quote.difference < 0 ? 'Refunded to you' : 'Difference') + '</td><td class="num">' + money(Math.abs(quote.difference)) + '</td></tr></table>'
        + '<div class="notice n-info mt small">' + (quote.difference > 0
          ? 'After you pay the difference, your old pass stops working immediately and a new pass for ' + esc(quote.toRoute.code) + ' is issued. No late fee applies to a route change.'
          : quote.difference < 0 ? 'Your route changes immediately: the old pass stops working and a new pass is issued. The transport office refunds ' + money(-quote.difference) + ' to your payment account.'
            : 'Your route changes immediately: the old pass stops working and a new pass is issued.') + '</div>'
        + '<div class="actions mt"><button class="btn" data-act="rc-confirm">Confirm route change</button><button class="btn btn-sec" data-act="rc-back">Back</button></div></div>';
      return html;
    }
    const first = routes[0];
    html += '<div class="card"><h2>Request a change</h2><form data-form="rc-quote"><div class="form-error" role="alert"></div><div class="row">'
      + '<div class="field"><label for="rcroute">New route</label><select id="rcroute" name="routeId" data-change="rc-route">' + routes.map((r) => '<option value="' + r.id + '">' + esc(r.code + ' · ' + r.name + ' — ' + money(r.fee)) + '</option>').join('') + '</select></div>'
      + '<div class="field"><label for="rcstop">Pickup stop</label><select id="rcstop" name="stopId">' + (first ? first.stops.map((s) => '<option value="' + s.id + '">' + esc(s.name + (s.pickupTime ? ' (' + s.pickupTime + ')' : '')) + '</option>').join('') : '') + '</select></div>'
      + '</div><button class="btn" type="submit"' + (st.inflight ? ' disabled' : '') + '>Calculate difference</button></form></div>';
    const hist = app.changes.history(user.id);
    if (hist.length) {
      html += '<div class="card"><h3>Route change history</h3>' + UI.table([
        { label: 'No.', html: (r) => esc(r.no) }, { label: 'Date', html: (r) => U.fmtDate(r.createdAt) },
        { label: 'From → To', html: (r) => esc(UI.routeLabel(r.fromRouteId)) + ' → ' + esc(UI.routeLabel(r.toRouteId)) },
        { label: 'Difference', num: true, html: (r) => money(r.difference) }, { label: 'Status', html: (r) => UI.badge(r.status) },
      ], hist) + '</div>';
    }
    return html;
  }

  /* ------------------------------- payment ------------------------------- */

  function findSemesterQuote(app, userId) {
    const now = app.now();
    return app.catalog.openInvoices(userId, 'semester').find((i) => i.lockedBy || i.expiresAt > now) || null;
  }

  function paymentStatusPanel(app, p) {
    const pending = app.payments.IN_FLIGHT.includes(p.status);
    return '<div class="card"><div class="card-head"><h2>' + (pending ? '<span class="spinner"></span> Waiting for confirmation' : 'Payment ' + esc(p.no)) + '</h2>' + UI.badge(p.status) + '</div>'
      + (pending ? '<div class="notice n-warn"><p><strong>Do not pay again.</strong> The payment service did not confirm in time. If money was deducted from your account it is held safely and will either be confirmed (you get your receipt and pass) or returned to you automatically. You can never be charged twice for this fee.</p><p class="small mb-0">This page updates by itself. The sandbox bank settles about 20 seconds after the timeout.</p></div>' : '')
      + '<dl class="kv small"><dt>Payment no.</dt><dd>' + esc(p.no) + '</dd><dt>Amount</dt><dd>' + money(p.amount) + '</dd><dt>Method</dt><dd>' + esc(p.methodLabel + ' · ' + p.payerRef) + '</dd><dt>Started</dt><dd>' + U.fmtDateTime(p.createdAt) + '</dd><dt>Reference key</dt><dd class="mono">' + esc(p.idempotencyKey) + '</dd></dl>'
      + '<h3 class="mt">Timeline</h3><ul class="timeline">' + (p.history || []).map((h) => '<li><strong>' + esc(app.payments.STATUS_LABEL[h.status] || h.status) + '</strong> · <span class="muted">' + U.fmtDateTime(h.at) + '</span><br>' + esc(h.note) + '</li>').join('') + '</ul>'
      + (pending ? '<button class="btn btn-sec" data-act="check-status" data-id="' + p.id + '">Check status now</button>' : '')
      + '</div>';
  }

  function methodFields(method, user) {
    if (method === 'card') {
      return '<div class="field"><label for="ch">Name on card</label><input id="ch" name="holder" autocomplete="cc-name" value="' + esc(user.name) + '"></div>'
        + '<div class="field"><label for="cn">Card number</label><input id="cn" name="cardNumber" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242"><div class="hint">Sandbox cards: 4242 4242 4242 4242 (success) · 4000 0000 0000 0002 (declined) · 4000 0000 0000 0119 (timeout after debit) · 4000 0000 0000 0259 (timeout then reversal)</div></div>'
        + '<div class="row"><div class="field"><label for="ce">Expiry (MM/YY)</label><input id="ce" name="expiry" placeholder="12/30" autocomplete="cc-exp"></div><div class="field"><label for="cc">CVC</label><input id="cc" name="cvc" inputmode="numeric" placeholder="123" autocomplete="cc-csc"></div></div>';
    }
    if (method === 'wallet') {
      return '<div class="field"><label for="wp">Wallet mobile number</label><input id="wp" name="phone" type="tel" placeholder="03001234567" value="' + esc(user.phone || '') + '"></div>'
        + '<div class="inline-form"><div class="field" style="flex:1"><label for="wo">One-time PIN</label><input id="wo" name="otp" inputmode="numeric" placeholder="6 digits"></div><button type="button" class="btn btn-sec" data-act="otp">Send OTP</button></div>'
        + '<p class="hint small mt-s">Sandbox OTP is always 123456.</p>';
    }
    return '<div class="grid grid-2" style="align-items:center"><div class="center">' + UI.codeVisual('raast:' + user.id, 140) + '<div class="small muted">Raast ID: fast-transport@raast</div></div>'
      + '<div><p class="small">Scan this QR in your banking app and approve the request.</p><input type="hidden" name="raastId" value="fast-transport@raast">'
      + '<label class="checkline"><input type="checkbox" name="approved"> I approved the payment in my banking app (simulated)</label></div></div>';
  }

  function payView(app, user, inv, st) {
    const now = app.now();
    const isChange = inv.type === 'route_change';
    const lastFail = app.db.filter('payments', (p) => p.invoiceId === inv.id && ['failed', 'reversed'].includes(p.status)).sort((a, b) => b.createdAt - a.createdAt)[0];
    const method = UI.state.payMethod || 'card';
    const title = isChange ? 'Pay route-change difference' : 'Pay transport fee';
    let bill = '<table class="bill">';
    if (isChange) {
      bill += '<tr><td>' + esc(inv.description) + '</td><td class="num">' + money(inv.baseFee) + '</td></tr>';
    } else {
      bill += '<tr><td>Route fee — ' + esc(UI.routeLabel(inv.routeId)) + '<br><span class="small muted">Pickup: ' + esc(UI.stopLabel(inv.routeId, inv.stopId)) + '</span></td><td class="num">' + money(inv.baseFee) + '</td></tr>'
        + '<tr><td>Late fee' + (inv.daysLate ? ' — ' + inv.daysLate + ' day' + (inv.daysLate > 1 ? 's' : '') + ' after due date ' + U.fmtDate(inv.dueDate) : ' (paid by due date ' + U.fmtDate(inv.dueDate) + ')') + '</td><td class="num">' + money(inv.lateFee) + '</td></tr>';
    }
    bill += '<tr class="total"><td>Total</td><td class="num">' + money(inv.total) + '</td></tr></table>';
    return '<div class="page-head"><div><h1>' + title + '</h1><p>Invoice ' + esc(inv.no) + ' · ' + esc(st.s.semesterName) + '</p></div></div>'
      + (lastFail ? '<div class="notice n-bad"><strong>Previous attempt ' + esc(lastFail.no) + ' ' + (lastFail.status === 'reversed' ? 'was reversed' : 'failed') + ':</strong> ' + esc((lastFail.history || []).slice(-1)[0].note) + ' No money was kept. You can try again.</div>' : '')
      + '<div class="split"><div class="card"><h2>Payment details</h2>'
      + '<div class="method-tabs" role="tablist">' + [['card', 'Card'], ['wallet', 'Mobile wallet'], ['raast', 'Raast QR']].map(([k, l]) => '<button type="button" role="tab" class="' + (method === k ? 'active' : '') + '" data-act="method" data-m="' + k + '">' + l + '</button>').join('') + '</div>'
      + '<form data-form="pay" novalidate autocomplete="off"><div class="form-error" role="alert"></div><input type="hidden" name="invoiceId" value="' + inv.id + '">'
      + methodFields(method, user)
      + '<div class="sandbox"><label for="scn">Sandbox: how should the payment service behave?</label><select id="scn" name="scenario">'
      + Object.entries(TF.MockGateway.SCENARIOS).map(([k, l]) => '<option value="' + k + '">' + esc(l) + '</option>').join('')
      + '</select><div class="hint">For testing constraint A. Real students would not see this.</div></div>'
      + '<button class="btn btn-lg btn-block" type="submit" id="paybtn">Pay ' + money(inv.total) + '</button>'
      + '<p class="center mt-s"><button type="button" class="btn btn-sm btn-ghost" data-act="double-pay" title="Sends two payment requests at the same moment, like a fast double click">Test: simulate double-click on Pay</button></p>'
      + '</form></div>'
      + '<div class="stack"><div class="card"><h2>Summary</h2>' + bill
      + '<div class="notice n-info mt small mb-0">This amount is locked for <strong><span data-countdown="' + inv.expiresAt + '" data-expired-refresh="1"></span></strong>. If the transport office changes the fee meanwhile, you still pay this amount. After that a new quote is prepared at the then-current fee.</div></div>'
      + '<div class="card small muted">Payments are processed by the <strong>PayFake sandbox</strong>. No real money moves. See <a href="#/s/wallet">your sandbox wallet</a>.</div></div></div>';
  }

  function resolveInvoice(app, user, params) {
    if (params.invoiceId) {
      const inv = app.db.get('invoices', params.invoiceId);
      return inv && inv.studentId === user.id ? inv : null;
    }
    return findSemesterQuote(app, user.id);
  }

  function renderPay(ctx) {
    const { app, user, params } = ctx;
    const st = state(app, user);
    const inv = resolveInvoice(app, user, params);
    if (params.invoiceId && !inv) return '<div class="notice n-bad">Invoice not found.</div>';
    if (inv && inv.lockedBy) {
      const p = app.payments.get(inv.lockedBy);
      return '<div class="page-head"><div><h1>Payment status</h1><p>Invoice ' + esc(inv.no) + '</p></div></div>' + paymentStatusPanel(app, p);
    }
    if (inv && inv.status === 'paid') {
      const p = app.payments.get(inv.paidBy);
      return '<div class="notice n-ok"><h3>✓ Paid</h3><p>This invoice was paid with ' + esc(p.no) + '.</p><a class="btn btn-sm" href="#/s/receipt/' + esc(p.receiptId) + '">View receipt</a></div>';
    }
    if (inv && inv.status === 'open' && inv.expiresAt > app.now()) return payView(app, user, inv, st);
    if (params.invoiceId) {
      return '<div class="notice n-warn"><h3>This quote is no longer open</h3><p>The route-change quote has ' + esc(inv.status === 'open' ? 'expired' : inv.status) + '. Please request the route change again to get an up-to-date difference.</p><a class="btn btn-sm" href="#/s/route">Change route</a></div>';
    }
    // Semester fee: review before creating a quote.
    if (!st.enr) return '<div class="notice n-info"><h3>Choose your route first</h3><p>Your fee depends on your route.</p><a class="btn btn-sm" href="#/s/route">Choose route</a></div>';
    if (st.enr.status === 'active') {
      const paid = st.pays.find((p) => p.status === 'succeeded' && p.invoiceType === 'semester');
      return '<div class="notice n-ok"><h3>✓ Your transport fee for ' + esc(st.s.semesterName) + ' is paid</h3>' + (paid ? '<p>Paid ' + money(paid.amount) + ' on ' + U.fmtDateTime(paid.confirmedAt) + ' (' + esc(paid.no) + ').</p><div class="actions"><a class="btn btn-sm" href="#/s/receipt/' + esc(paid.receiptId) + '">View receipt</a><a class="btn btn-sm btn-sec" href="#/s/pass">Bus pass</a></div>' : '') + '</div>';
    }
    const p = st.preview;
    if (!p) return '<div class="notice n-info">Choose your route first. <a href="#/s/route">Choose route</a></div>';
    return '<div class="page-head"><div><h1>Pay transport fee</h1><p>' + esc(st.s.semesterName) + '</p></div></div>'
      + '<div class="card" style="max-width:620px"><h2>Review your fee</h2>'
      + '<dl class="kv mb"><dt>Route</dt><dd>' + esc(UI.routeLabel(p.route.id)) + '</dd><dt>Pickup stop</dt><dd>' + esc(UI.stopLabel(p.route.id, p.enrollment.stopId)) + ' <a class="small" href="#/s/route">change</a></dd><dt>Due date</dt><dd>' + U.fmtDate(p.dueDate) + '</dd></dl>'
      + '<table class="bill"><tr><td>Route fee</td><td class="num">' + money(p.baseFee) + '</td></tr><tr><td>Late fee' + (p.daysLate ? ' (' + p.daysLate + ' day' + (p.daysLate > 1 ? 's' : '') + ' late)' : '') + '</td><td class="num">' + money(p.lateFee) + '</td></tr><tr class="total"><td>Total</td><td class="num">' + money(p.total) + '</td></tr></table>'
      + '<p class="small muted mt">Late fee rule: ' + esc(app.catalog.describeLateRule()) + '</p>'
      + '<button class="btn btn-lg" data-act="quote">Proceed to payment</button></div>';
  }

  async function submitPay(app, user, data, method) {
    const details = method === 'card' ? { holder: data.holder, cardNumber: data.cardNumber, expiry: data.expiry, cvc: data.cvc }
      : method === 'wallet' ? { phone: data.phone, otp: data.otp } : { approved: !!data.approved, raastId: data.raastId };
    return app.payments.pay({ studentId: user.id, invoiceId: data.invoiceId, method, details, scenario: data.scenario });
  }

  function afterPay(res) {
    if (res.outcome === 'succeeded') {
      UI.toast('Payment successful. Your receipt and bus pass are ready.', 'ok');
      UI.go('/s/receipt/' + res.payment.receiptId);
    } else if (res.outcome === 'pending') {
      UI.toast('The payment service timed out. We are confirming with the bank — do not pay again.', 'warn');
      UI.refresh(true);
    } else if (res.outcome === 'duplicate_request') {
      UI.toast('This payment is already being processed. You will not be charged twice.', 'warn');
      UI.refresh(true);
    } else {
      UI.toast('Payment failed: ' + ((res.payment.history || []).slice(-1)[0] || {}).note, 'error');
      UI.refresh(true);
    }
  }

  const payDef = {
    role: 'student', title: 'Pay fee',
    live: (ctx) => { const inv = resolveInvoice(ctx.app, ctx.user, ctx.params); return !!(inv && inv.lockedBy); },
    render: renderPay,
    actions: {
      quote(el, ctx) { ctx.app.catalog.getQuote(ctx.user.id); UI.render(); },
      method(el) { UI.state.payMethod = el.dataset.m; UI.render(); },
      otp() { UI.toast('Sandbox: your OTP is 123456', 'ok'); },
      async 'check-status'(el, ctx) {
        const p = await ctx.app.payments.reconcile(el.dataset.id);
        UI.toast('Status: ' + ctx.app.payments.STATUS_LABEL[p.status], p.status === 'succeeded' ? 'ok' : 'warn');
        if (p.status === 'succeeded') UI.go('/s/receipt/' + p.receiptId); else UI.refresh(true);
      },
      async 'double-pay'(el, ctx) {
        const form = el.closest('form');
        const data = UI.formData(form);
        const method = UI.state.payMethod || 'card';
        const results = await Promise.allSettled([submitPay(ctx.app, ctx.user, data, method), submitPay(ctx.app, ctx.user, data, method)]);
        const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
        if (!ok.length) throw results[0].reason;
        const ids = new Set(ok.map((r) => r.payment.id));
        UI.toast('Two requests sent at once → ' + ids.size + ' payment processed (' + ok.map((r) => r.outcome).join(' + ') + ').', 'ok');
        const main = ok.find((r) => r.outcome !== 'duplicate_request') || ok[0];
        setTimeout(() => afterPay(main), 400);
      },
    },
    forms: {
      async pay(data, form, ctx, btn) {
        const method = UI.state.payMethod || 'card';
        const label = btn.innerHTML;
        btn.innerHTML = '<span class="spinner"></span> Contacting payment service…';
        try {
          const res = await submitPay(ctx.app, ctx.user, data, method);
          afterPay(res);
        } catch (e) {
          if (e.code === 'QUOTE_EXPIRED' || e.code === 'INVOICE_CLOSED') { UI.toast(e.message, 'warn'); UI.render(); return; }
          throw e;
        } finally {
          if (document.body.contains(btn)) btn.innerHTML = label;
        }
      },
    },
  };
  UI.register('/s/pay', Object.assign({ nav: 'Pay fee', navOrder: 3, navBadge: (app, u) => { const e = app.catalog.enrollment(u.id); return e && e.status === 'unpaid' ? '!' : 0; } }, payDef));
  UI.register('/s/pay/:invoiceId', payDef);

  /* ------------------------------- receipt ------------------------------- */
  UI.register('/s/receipt/:id', {
    role: 'student', title: 'E-receipt',
    render(ctx) {
      const { app, user, params } = ctx;
      const r = app.payments.receipt(params.id);
      if (!r || r.studentId !== user.id) return '<div class="notice n-bad">Receipt not found.</div>';
      const p = app.payments.get(r.paymentId);
      return '<div class="actions no-print mb"><button class="btn" data-act="print">Print / save as PDF</button><a class="btn btn-sec" href="#/s/pass">Open bus pass</a><a class="btn btn-sec" href="#/s/history">Payment history</a></div>'
        + '<div class="receipt"><div class="receipt-head"><div><div class="brand" style="color:var(--ink)"><span class="brand-mark">FT</span><span>FAST-NUCES Karachi<small style="color:var(--muted)">Transport Office · Electronic receipt</small></span></div></div>'
        + '<div class="right"><div class="stamp">PAID</div><div class="small muted mt-s">' + esc(r.no) + '</div></div></div>'
        + '<dl class="kv"><dt>Student</dt><dd>' + esc(user.name) + ' (' + esc(user.loginId) + ')</dd><dt>Semester</dt><dd>' + esc(r.semester) + '</dd>'
        + '<dt>Route</dt><dd>' + esc(UI.routeLabel(r.routeId)) + '</dd><dt>Pickup stop</dt><dd>' + esc(UI.stopLabel(r.routeId, r.stopId)) + '</dd>'
        + '<dt>Paid on</dt><dd>' + U.fmtDateTime(r.issuedAt) + '</dd><dt>Method</dt><dd>' + esc(r.method + ' · ' + r.payerRef) + '</dd>'
        + '<dt>Payment no.</dt><dd>' + esc(p ? p.no : '') + '</dd><dt>Gateway ref.</dt><dd class="mono">' + esc(r.chargeId) + '</dd>'
        + (r.passSerial ? '<dt>Bus pass</dt><dd class="mono">' + esc(r.passSerial) + '</dd>' : '') + '</dl>'
        + '<table class="bill mt">' + (r.type === 'route_change'
          ? '<tr><td>' + esc(r.description || 'Route change difference') + '</td><td class="num">' + money(r.baseFee) + '</td></tr>'
          : '<tr><td>Transport fee (' + esc(UI.routeLabel(r.routeId)) + ')</td><td class="num">' + money(r.baseFee) + '</td></tr><tr><td>Late fee' + (r.daysLate ? ' (' + r.daysLate + ' days)' : '') + '</td><td class="num">' + money(r.lateFee) + '</td></tr>')
        + '<tr class="total"><td>Total paid</td><td class="num">' + money(r.amount) + '</td></tr></table>'
        + (p && p.refundedAmount ? '<p class="mt"><span class="badge b-info">Refunded ' + money(p.refundedAmount) + '</span></p>' : '')
        + '<p class="small muted mt">This is a computer-generated receipt from the FAST Transport Fee Payment System (simulation). Verify at the transport office with the receipt number.</p></div>';
    },
    actions: { print() { window.print(); } },
  });

  /* ------------------------------- bus pass ------------------------------ */
  UI.register('/s/pass', {
    role: 'student', title: 'Bus pass', nav: 'Bus pass', navOrder: 4, live: true,
    render(ctx) {
      const { app, user } = ctx;
      const st = state(app, user);
      const others = app.db.filter('passes', (p) => p.studentId === user.id && p.id !== (st.pass && st.pass.id)).sort((a, b) => b.issuedAt - a.issuedAt);
      let html = '<div class="page-head"><div><h1>Digital bus pass</h1><p>Show this to the bus staff when boarding. They check the pass code against the office records.</p></div></div>';
      if (st.pass) {
        html += '<div class="split"><div>' + passCard(app, st.pass) + '<div class="actions mt"><button class="btn" data-act="copy" data-code="' + esc(st.pass.token) + '">Copy pass code</button><button class="btn btn-sec" data-act="print">Print</button></div></div>'
          + '<div class="card small"><h3>How it works</h3><p>Your pass code is digitally signed by the transport office. Bus staff scan or paste it; the system confirms the signature, the semester, the expiry date and that the bus is on your route.</p><p>If you change route, this pass stops working at once and a new one is issued. If someone edits the code, the signature check fails.</p></div></div>';
      } else {
        html += '<div class="notice n-info"><h3>No active pass</h3><p>' + (st.enr && st.enr.status === 'unpaid' ? 'Pay your transport fee to get your pass.' : !st.enr ? 'Choose a route and pay your fee to get a pass.' : 'You do not have an active pass for this semester.') + '</p>'
          + (st.enr && st.enr.status === 'active' ? '' : '<a class="btn btn-sm" href="#/s/' + (st.enr ? 'pay' : 'route') + '">' + (st.enr ? 'Pay fee' : 'Choose route') + '</a>') + '</div>';
      }
      if (others.length) {
        html += '<div class="card mt"><h3>Older passes (no longer valid)</h3>' + UI.table([
          { label: 'Serial', html: (p) => '<span class="mono">' + esc(p.serial) + '</span>' }, { label: 'Route', html: (p) => esc(UI.routeLabel(p.routeId)) },
          { label: 'Semester', html: (p) => esc(p.semester) }, { label: 'Status', html: (p) => UI.badge(p.status === 'active' ? 'expired' : p.status) },
          { label: 'Reason', html: (p) => esc(p.revokeReason ? app.passes.REVOKE_TEXT[p.revokeReason] || p.revokeReason : 'Semester ended') },
        ], others) + '</div>';
      }
      return html;
    },
    actions: { copy(el) { UI.copy(el.dataset.code); }, print() { window.print(); } },
  });

  /* ------------------------------- history ------------------------------- */
  UI.register('/s/history', {
    role: 'student', title: 'Payment history', nav: 'Payment history', navOrder: 5, live: true,
    render(ctx) {
      const { app, user } = ctx;
      const pays = app.payments.forStudent(user.id);
      const reqs = app.db.filter('refundRequests', (r) => r.studentId === user.id);
      const recs = app.db.filter('refundRecords', (r) => r.studentId === user.id);
      return '<div class="page-head"><div><h1>Payment history</h1><p>All your payment attempts, including failed ones, with receipts.</p></div></div>'
        + '<div class="card">' + UI.table([
          { label: 'Date', html: (p) => U.fmtDateTime(p.createdAt) }, { label: 'Payment', html: (p) => esc(p.no) },
          { label: 'For', html: (p) => esc((p.invoiceType === 'route_change' ? 'Route change · ' : 'Semester fee · ') + p.semester) },
          { label: 'Method', html: (p) => esc(p.payerRef) }, { label: 'Amount', num: true, html: (p) => money(p.amount) },
          { label: 'Status', html: (p) => UI.badge(p.status) + (p.refundedAmount && p.status === 'succeeded' ? ' <span class="badge b-info">' + money(p.refundedAmount) + ' refunded</span>' : '') },
          { label: '', html: (p) => p.receiptId ? '<a href="#/s/receipt/' + esc(p.receiptId) + '">Receipt</a>' : app.payments.IN_FLIGHT.includes(p.status) ? '<a href="#/s/pay' + (p.invoiceType === 'route_change' ? '/' + esc(p.invoiceId) : '') + '">Status</a>' : '' },
        ], pays, 'No payments yet.') + '</div>'
        + (reqs.length || recs.length ? '<div class="card"><h3>Refunds</h3>' + UI.table([
          { label: 'Date', html: (r) => U.fmtDate(r.createdAt || r.at) }, { label: 'Reason', html: (r) => esc(r.reason) },
          { label: 'Amount', num: true, html: (r) => money(r.amount) }, { label: 'Status', html: (r) => UI.badge(r.status || 'processed') },
        ], reqs.concat(recs.filter((r) => r.kind === 'cancellation'))) + '</div>' : '');
    },
  });

  /* --------------------------- sandbox wallet ---------------------------- */
  UI.register('/s/wallet', {
    role: 'student', title: 'Sandbox wallet', nav: 'Sandbox wallet', navOrder: 6, navGroup: 'Simulation', live: true,
    render(ctx) {
      const { app, user } = ctx;
      const bal = app.gateway.balance(user.id);
      const led = app.gateway.ledger(user.id);
      return '<div class="page-head"><div><h1>Sandbox wallet</h1><p>Your pretend bank account at the PayFake sandbox. Every rupee deducted or returned is listed here, so you can check you were never charged twice.</p></div></div>'
        + '<div class="grid grid-3 mb"><div class="stat ok"><div class="label">Balance</div><div class="value">' + money(bal) + '</div><div class="sub">Starting balance ' + money(app.gateway.startingBalance) + '</div></div>'
        + '<div class="stat"><div class="label">Total deducted</div><div class="value">' + money(-led.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0)) + '</div></div>'
        + '<div class="stat"><div class="label">Total returned</div><div class="value">' + money(led.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0)) + '</div></div></div>'
        + '<div class="card"><h3>Bank statement (sandbox)</h3>' + UI.table([
          { label: 'Date', html: (l) => U.fmtDateTime(l.at) }, { label: 'Type', html: (l) => UI.badge(l.type === 'debit' ? 'pending' : 'succeeded', l.type) },
          { label: 'Description', html: (l) => esc(l.note) }, { label: 'Gateway ref.', html: (l) => '<span class="mono small">' + esc(l.chargeId) + '</span>' },
          { label: 'Amount', num: true, html: (l) => (l.amount > 0 ? '+' : '') + money(l.amount) }, { label: 'Balance', num: true, html: (l) => money(l.balance) },
        ], led, 'No transactions yet.') + '</div>';
    },
  });

  /* ------------------------------- account ------------------------------- */
  UI.register('/s/account', {
    role: 'student', title: 'Account', nav: 'Account', navOrder: 7, navGroup: 'Simulation',
    render(ctx) {
      const u = ctx.user;
      return '<div class="page-head"><div><h1>My account</h1></div></div><div class="grid grid-2"><div class="card"><dl class="kv"><dt>Name</dt><dd>' + esc(u.name) + '</dd><dt>Roll number</dt><dd>' + esc(u.loginId) + '</dd><dt>Email</dt><dd>' + esc(u.email) + '</dd><dt>Mobile</dt><dd>' + esc(u.phone || '—') + '</dd><dt>Member since</dt><dd>' + U.fmtDate(u.createdAt) + '</dd></dl></div>'
        + '<div class="card"><h3>Change password</h3><form data-form="pw"><div class="form-error" role="alert"></div><div class="field"><label for="op">Current password</label><input id="op" type="password" name="old" autocomplete="current-password"></div><div class="field"><label for="np">New password</label><input id="np" type="password" name="new" autocomplete="new-password"></div><button class="btn" type="submit">Update password</button></form></div></div>';
    },
    forms: {
      pw(data, form, ctx) { ctx.app.auth.changePassword(ctx.user.id, data.old, data.new); form.reset(); UI.toast('Password updated.', 'ok'); },
    },
  });
})();
