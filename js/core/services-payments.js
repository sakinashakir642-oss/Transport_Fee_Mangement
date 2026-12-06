/*
 * services-payments.js — online payment, confirmation, reconciliation, refunds.
 *
 * CONSTRAINT A — "never charge twice, never mark paid without money":
 *
 *  1. Before calling the gateway, a Payment row is written with status
 *     'processing' and a unique idempotency key  <invoiceId>-A<attempt>.
 *     The invoice is locked to that payment (invoice.lockedBy).
 *  2. While an invoice has a payment that is processing / pending_confirmation /
 *     succeeded, any further "Pay" request returns that same payment
 *     (double click, second tab, retry) — no second gateway call is made.
 *  3. The gateway itself also deduplicates by idempotency key, so even a retry of
 *     the very same request cannot debit twice.
 *  4. If the gateway times out, the payment becomes 'pending_confirmation'. The
 *     student is NOT marked as paid and gets NO pass. The truth arrives later via
 *     a signed webhook or by reconciliation (query by idempotency key):
 *        captured -> succeeded (receipt + pass)      reversed/declined -> reversed/failed
 *        not_found after the grace period -> failed (bank never got the request)
 *  5. A payment is marked succeeded only when the gateway reports 'captured' for
 *     the exact invoice amount. Webhooks with a bad signature are rejected.
 *  6. Safety net: if money is ever captured for an invoice that was already paid
 *     by another payment, that payment is marked 'duplicate' and auto-refunded.
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  TF.services = TF.services || {};
  const U = TF.util;
  const { AppError } = U;

  const IN_FLIGHT = ['processing', 'pending_confirmation'];
  const STATUS_LABEL = {
    processing: 'Processing', pending_confirmation: 'Awaiting bank confirmation', succeeded: 'Paid',
    failed: 'Failed', reversed: 'Reversed (money returned)', refunded: 'Refunded', duplicate: 'Duplicate (auto-refunded)',
    needs_review: 'Needs review',
  };
  const METHOD_LABEL = { card: 'Debit/Credit card', wallet: 'Mobile wallet', raast: 'Raast QR' };

  TF.services.payments = function (app) {
    const db = app.db;
    const gw = app.gateway;
    const cfg = app.config;

    function get(id) { return db.get('payments', id); }

    function pushHistory(p, status, note) {
      return (p.history || []).concat([{ at: app.now(), status, note: note || '' }]);
    }

    function setStatus(paymentId, status, note, extra) {
      const p = get(paymentId);
      return db.update('payments', paymentId, Object.assign({ status, updatedAt: app.now(), history: pushHistory(p, status, note) }, extra || {}));
    }

    function validateDetails(method, details) {
      details = details || {};
      if (method === 'card') {
        const num = String(details.cardNumber || '').replace(/\s/g, '');
        if (!U.luhn(num)) throw new AppError('VALIDATION', 'Card number is not valid.');
        const m = /^(\d{2})\/(\d{2})$/.exec(String(details.expiry || '').trim());
        if (!m || +m[1] < 1 || +m[1] > 12) throw new AppError('VALIDATION', 'Expiry must be MM/YY.');
        const exp = new Date(2000 + +m[2], +m[1], 0, 23, 59, 59).getTime();
        if (exp < app.now()) throw new AppError('VALIDATION', 'This card has expired.');
        if (!/^\d{3,4}$/.test(String(details.cvc || ''))) throw new AppError('VALIDATION', 'CVC must be 3 or 4 digits.');
        if (String(details.holder || '').trim().length < 3) throw new AppError('VALIDATION', 'Enter the name on the card.');
        return { payerRef: 'Card •••• ' + num.slice(-4) };
      }
      if (method === 'wallet') {
        const phone = String(details.phone || '').replace(/[\s-]/g, '');
        if (!/^03\d{9}$/.test(phone)) throw new AppError('VALIDATION', 'Wallet number must look like 03001234567.');
        if (String(details.otp || '') !== '123456') throw new AppError('VALIDATION', 'Incorrect OTP. (Sandbox OTP is 123456.)');
        return { payerRef: 'Wallet ' + phone.slice(0, 4) + '•••' + phone.slice(-4) };
      }
      if (method === 'raast') {
        if (!details.approved) throw new AppError('VALIDATION', 'Approve the Raast request in your banking app first.');
        return { payerRef: 'Raast ' + (details.raastId || 'QR') };
      }
      throw new AppError('VALIDATION', 'Choose a payment method.');
    }

    /** Sandbox card numbers that force a behaviour (like real gateway test cards). */
    function scenarioFromCard(method, details, scenario) {
      if (method !== 'card' || (scenario && scenario !== 'success')) return scenario || 'success';
      const num = String((details || {}).cardNumber || '').replace(/\s/g, '');
      return ({ '4000000000000002': 'decline', '4000000000000119': 'timeout_after_debit', '4000000000000259': 'timeout_reversal' })[num] || 'success';
    }

    /**
     * Pay an invoice. Returns { payment, outcome } where outcome is
     * 'succeeded' | 'pending' | 'failed' | 'duplicate_request'.
     */
    async function pay(req) {
      const studentId = req.studentId;
      const method = req.method;
      const check = validateDetails(method, req.details);
      const scenario = scenarioFromCard(method, req.details, req.scenario);
      if (!TF.MockGateway.SCENARIOS[scenario]) throw new AppError('VALIDATION', 'Unknown sandbox scenario.');

      // Step 1 (atomic): reserve the invoice for exactly one payment.
      const start = db.tx(() => {
        const inv = db.get('invoices', req.invoiceId);
        if (!inv || inv.studentId !== studentId) throw new AppError('NOT_FOUND', 'Invoice not found.');
        const existing = db.find('payments', (p) => p.invoiceId === inv.id && (IN_FLIGHT.includes(p.status) || p.status === 'succeeded'));
        if (existing) return { duplicate: true, payment: existing };
        if (inv.status !== 'open') throw new AppError('INVOICE_CLOSED', 'This invoice is ' + inv.status + '. Please refresh.');
        if (inv.expiresAt <= app.now()) throw new AppError('QUOTE_EXPIRED', 'This quote has expired. A new quote will be prepared at the current fee.');
        if (inv.type === 'route_change') {
          const rc = db.get('routeChanges', inv.routeChangeId);
          if (!rc || rc.status !== 'awaiting_payment') throw new AppError('INVOICE_CLOSED', 'This route-change request is no longer open.');
        }
        const attempt = db.filter('payments', (p) => p.invoiceId === inv.id).length + 1;
        const now = app.now();
        const p = db.insert('payments', {
          id: U.uid('pay'), no: 'PAY-' + U.pad(db.seq('payment'), 6), invoiceId: inv.id, invoiceType: inv.type,
          studentId, semester: inv.semester, routeId: inv.routeId, amount: inv.total, baseFee: inv.baseFee, lateFee: inv.lateFee,
          method, methodLabel: METHOD_LABEL[method], payerRef: check.payerRef, scenario,
          idempotencyKey: inv.id + '-A' + attempt, attempt, status: 'processing', chargeId: null,
          refundedAmount: 0, createdAt: now, updatedAt: now, lastCheckedAt: now,
          history: [{ at: now, status: 'processing', note: 'Sent to payment service (' + METHOD_LABEL[method] + ')' }],
        });
        db.update('invoices', inv.id, { lockedBy: p.id });
        app.audit('PAYMENT_STARTED', { payment: p.no, invoice: inv.no, amount: p.amount, key: p.idempotencyKey }, studentActor(studentId));
        return { payment: p };
      });
      if (start.duplicate) {
        app.audit('DUPLICATE_PAY_BLOCKED', { payment: start.payment.no }, studentActor(studentId));
        return { payment: U.clone(start.payment), outcome: 'duplicate_request' };
      }

      // Step 2: talk to the gateway (async — the invoice stays locked meanwhile).
      const pay0 = start.payment;
      let res;
      try {
        res = await gw.charge({
          idempotencyKey: pay0.idempotencyKey, payerId: studentId, amount: pay0.amount, method, scenario,
          description: 'FAST Transport ' + pay0.semester + ' ' + pay0.no,
        });
      } catch (e) {
        if (e.code === 'GATEWAY_TIMEOUT') {
          db.tx(() => setStatus(pay0.id, 'pending_confirmation', 'Payment service timed out. Waiting for bank confirmation — the student is not marked as paid yet.', { lastCheckedAt: app.now() }));
          app.auditTx('PAYMENT_TIMEOUT', { payment: pay0.no }, studentActor(studentId));
          return { payment: U.clone(get(pay0.id)), outcome: 'pending' };
        }
        db.tx(() => {
          setStatus(pay0.id, 'failed', e.message);
          unlockInvoice(pay0.invoiceId, pay0.id);
        });
        throw e;
      }
      // Step 3: apply what the gateway told us.
      const p = await applyGatewayResult(pay0.id, res, 'gateway response');
      return { payment: U.clone(p), outcome: outcomeOf(p.status) };
    }

    function outcomeOf(status) {
      if (status === 'succeeded') return 'succeeded';
      if (IN_FLIGHT.includes(status)) return 'pending';
      return 'failed';
    }

    function unlockInvoice(invoiceId, paymentId) {
      const inv = db.get('invoices', invoiceId);
      if (inv && inv.lockedBy === paymentId) db.update('invoices', invoiceId, { lockedBy: null });
    }

    function studentActor(studentId) {
      const u = db.get('users', studentId);
      return { id: studentId, label: u ? u.loginId : studentId };
    }

    /** Move a payment to the state the gateway reports. Safe to call repeatedly. */
    async function applyGatewayResult(paymentId, res, source) {
      const p = get(paymentId);
      if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
      switch (res.status) {
        case 'captured': {
          const r = finalizeSuccess(paymentId, res, source);
          if (r.refundDuplicate) await refundDuplicate(paymentId, res.chargeId);
          return get(paymentId);
        }
        case 'pending':
          db.tx(() => {
            if (p.status === 'processing') setStatus(paymentId, 'pending_confirmation', 'Bank reports the debit as pending (' + source + ').', { lastCheckedAt: app.now() });
            else db.update('payments', paymentId, { lastCheckedAt: app.now() });
          });
          return get(paymentId);
        case 'declined':
          if (p.status === 'succeeded') return markNeedsReview(paymentId, 'Gateway reports declined but payment was succeeded');
          if (['failed', 'reversed'].includes(p.status)) return p;
          db.tx(() => {
            setStatus(paymentId, 'failed', res.reason || 'Declined', { chargeId: res.chargeId || null, lastCheckedAt: app.now() });
            unlockInvoice(p.invoiceId, paymentId);
            app.audit('PAYMENT_FAILED', { payment: p.no, reason: res.reason }, studentActor(p.studentId));
          });
          return get(paymentId);
        case 'reversed':
          return markReversed(paymentId, res, source);
        case 'refunded':
          if (p.status !== 'refunded' && p.status !== 'duplicate') {
            db.tx(() => setStatus(paymentId, 'refunded', 'Gateway reports the charge as refunded (' + source + ').', { refundedAmount: p.amount }));
          }
          return get(paymentId);
        case 'not_found': {
          const age = app.now() - p.createdAt;
          if (IN_FLIGHT.includes(p.status) && age >= cfg.NOT_FOUND_GRACE_MS) {
            db.tx(() => {
              setStatus(paymentId, 'failed', 'Payment service has no record of this payment: no money was taken.', { lastCheckedAt: app.now() });
              unlockInvoice(p.invoiceId, paymentId);
              app.audit('PAYMENT_FAILED', { payment: p.no, reason: 'not found at gateway' }, studentActor(p.studentId));
            });
          } else if (IN_FLIGHT.includes(p.status)) {
            db.tx(() => db.update('payments', paymentId, { lastCheckedAt: app.now() }));
          }
          return get(paymentId);
        }
        default:
          throw new AppError('GW_UNKNOWN', 'Unknown gateway status ' + res.status);
      }
    }

    function markNeedsReview(paymentId, note) {
      db.tx(() => {
        setStatus(paymentId, 'needs_review', note);
        app.audit('PAYMENT_NEEDS_REVIEW', { payment: get(paymentId).no, note });
      });
      return get(paymentId);
    }

    function finalizeSuccess(paymentId, res, source) {
      return db.tx(() => {
        const p = get(paymentId);
        if (p.status === 'succeeded' || p.status === 'duplicate') return { payment: p };
        if (res.amount !== p.amount) {
          setStatus(paymentId, 'needs_review', 'Captured amount ' + res.amount + ' does not match invoice amount ' + p.amount + '.', { chargeId: res.chargeId });
          app.audit('AMOUNT_MISMATCH', { payment: p.no, expected: p.amount, captured: res.amount });
          return { payment: p };
        }
        const inv = db.get('invoices', p.invoiceId);
        const paidByOther = inv.status === 'paid' && inv.paidBy !== p.id;
        const rc = inv.type === 'route_change' ? db.get('routeChanges', inv.routeChangeId) : null;
        const enr = db.get('enrollments', inv.type === 'semester'
          ? (app.catalog.enrollment(p.studentId, inv.semester) || {}).id
          : rc && rc.enrollmentId);
        const unusable = inv.status === 'void' || paidByOther
          || (inv.type === 'semester' && (!enr || enr.status === 'active' || enr.routeId !== inv.routeId))
          || (inv.type === 'route_change' && (!rc || rc.status !== 'awaiting_payment'));
        if (unusable) {
          setStatus(paymentId, 'duplicate', 'Money received but this fee was already settled — refunding automatically.', { chargeId: res.chargeId, confirmedAt: app.now() });
          unlockInvoice(inv.id, paymentId);
          app.audit('DUPLICATE_CAPTURE', { payment: p.no, invoice: inv.no });
          return { payment: p, refundDuplicate: true };
        }
        const now = app.now();
        const receipt = db.insert('receipts', {
          id: U.uid('rcp'), no: 'RCPT-' + inv.semester + '-' + U.pad(db.seq('receipt'), 5),
          paymentId: p.id, invoiceId: inv.id, studentId: p.studentId, semester: inv.semester, type: inv.type,
          routeId: inv.routeId, stopId: inv.stopId, baseFee: inv.baseFee, lateFee: inv.lateFee, amount: p.amount,
          daysLate: inv.daysLate || 0, method: p.methodLabel, payerRef: p.payerRef, chargeId: res.chargeId,
          description: inv.description || '', issuedAt: now,
        });
        setStatus(paymentId, 'succeeded', 'Confirmed by ' + source + '. Charge ' + res.chargeId + '.', { chargeId: res.chargeId, confirmedAt: now, confirmSource: source, receiptId: receipt.id });
        db.update('invoices', inv.id, { status: 'paid', paidBy: p.id, paidAt: now, lockedBy: null });
        if (inv.type === 'semester') {
          db.update('enrollments', enr.id, { status: 'active', feeBasis: inv.baseFee, paidAt: now });
          const pass = app.passes.issue(enr.id);
          db.update('receipts', receipt.id, { passId: pass.id, passSerial: pass.serial });
        } else {
          const pass = app.changes.complete(rc.id);
          db.update('receipts', receipt.id, { passId: pass.id, passSerial: pass.serial });
        }
        app.audit('PAYMENT_SUCCEEDED', { payment: p.no, amount: p.amount, receipt: receipt.no, via: source }, studentActor(p.studentId));
        return { payment: get(paymentId) };
      });
    }

    async function refundDuplicate(paymentId, chargeId) {
      const p = get(paymentId);
      try {
        await gw.refund(chargeId, p.amount, 'Automatic refund of duplicate payment ' + p.no);
        db.tx(() => {
          db.update('payments', paymentId, { refundedAmount: p.amount, history: pushHistory(get(paymentId), 'duplicate', 'Auto-refunded ' + U.money(p.amount) + ' to the student.') });
          app.audit('DUPLICATE_REFUNDED', { payment: p.no, amount: p.amount });
        });
      } catch (e) {
        markNeedsReview(paymentId, 'Automatic duplicate refund failed: ' + e.message);
      }
    }

    function markReversed(paymentId, res, source) {
      db.tx(() => {
        const p = get(paymentId);
        if (p.status === 'reversed') return;
        if (p.status === 'succeeded') {
          // Money was taken back after we had confirmed: undo the effects.
          const inv = db.get('invoices', p.invoiceId);
          db.update('invoices', inv.id, { status: 'open', paidBy: null, paidAt: null, lockedBy: null, expiresAt: app.now() });
          if (inv.type === 'semester') {
            const enr = app.catalog.enrollment(p.studentId, inv.semester);
            if (enr) db.update('enrollments', enr.id, { status: 'unpaid' });
            const pass = app.passes.activePass(p.studentId, inv.semester);
            if (pass) app.passes.revoke(pass.id, 'PAYMENT_REVERSED', 'Payment ' + p.no + ' was reversed by the bank');
          }
        }
        setStatus(paymentId, 'reversed', 'Bank reversed the debit; the money was returned to the student (' + source + ').', { chargeId: res.chargeId || p.chargeId, lastCheckedAt: app.now() });
        unlockInvoice(p.invoiceId, paymentId);
        app.audit('PAYMENT_REVERSED', { payment: p.no }, studentActor(p.studentId));
      });
      return get(paymentId);
    }

    /** Ask the gateway for the truth about one payment. */
    async function reconcile(paymentId) {
      const p = get(paymentId);
      if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
      const res = await gw.query(p.idempotencyKey);
      return applyGatewayResult(paymentId, res, 'reconciliation');
    }

    /** Reconcile every payment that has been waiting longer than the interval. */
    async function reconcileStale(force) {
      const now = app.now();
      const stale = db.filter('payments', (p) => IN_FLIGHT.includes(p.status)
        && (force || now - (p.lastCheckedAt || p.createdAt) >= cfg.RECONCILE_EVERY_MS)
        && !(p.status === 'processing' && now - p.createdAt < cfg.RECONCILE_EVERY_MS));
      let changed = 0;
      for (const p of stale) {
        const before = p.status;
        const after = await reconcile(p.id);
        if (after.status !== before) changed++;
      }
      return { checked: stale.length, changed };
    }

    /** Process a webhook from the payment service. Signature must be valid. */
    async function handleWebhook(evt) {
      const expected = TF.crypto.hmacSha256(gw.secret, evt.payload);
      if (!evt.signature || !TF.crypto.safeEqual(expected, evt.signature)) {
        app.auditTx('WEBHOOK_REJECTED', { reason: 'bad signature' });
        return { accepted: false, reason: 'bad signature' };
      }
      let body;
      try { body = JSON.parse(evt.payload); } catch (e) { return { accepted: false, reason: 'bad payload' }; }
      const p = db.find('payments', (x) => x.idempotencyKey === body.merchantKey);
      if (!p) {
        app.auditTx('WEBHOOK_UNMATCHED', { type: body.type, key: body.merchantKey });
        return { accepted: true, matched: false };
      }
      if (body.type === 'charge.succeeded') await applyGatewayResult(p.id, { status: 'captured', amount: body.amount, chargeId: body.chargeId }, 'webhook');
      else if (body.type === 'charge.reversed') markReversed(p.id, { chargeId: body.chargeId }, 'webhook');
      return { accepted: true, matched: true, type: body.type };
    }

    /* ------------------------------ office -------------------------------- */

    /** Office verification: confirm a paid payment against the gateway's records. */
    async function verify(paymentId) {
      app.requireRole('office');
      const p = get(paymentId);
      if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
      if (p.status !== 'succeeded') throw new AppError('NOT_VERIFIABLE', 'Only paid payments can be verified.');
      const res = await gw.query(p.idempotencyKey);
      const ok = ['captured', 'refunded'].includes(res.status) && res.amount === p.amount && res.chargeId === p.chargeId;
      db.tx(() => {
        db.update('payments', paymentId, ok
          ? { verifiedAt: app.now(), verifiedBy: app.actorLabel(), verifyIssue: null }
          : { verifyIssue: 'Gateway shows ' + res.status + ' / ' + U.money(res.amount || 0) });
        app.audit(ok ? 'PAYMENT_VERIFIED' : 'PAYMENT_VERIFY_MISMATCH', { payment: p.no, gateway: res.status });
      });
      return { ok, gateway: res };
    }

    async function verifyAll() {
      app.requireRole('office');
      const list = db.filter('payments', (p) => p.status === 'succeeded' && !p.verifiedAt);
      const results = await Promise.all(list.map((p) => verify(p.id))); // independent checks, run in parallel
      const ok = results.filter((r) => r.ok).length;
      return { ok, bad: results.length - ok };
    }

    function refundable(studentId, semester) {
      return db.filter('payments', (p) => p.studentId === studentId && p.semester === semester && p.status === 'succeeded')
        .map((p) => ({ payment: p, left: p.amount - (p.refundedAmount || 0) }))
        .filter((x) => x.left > 0)
        .sort((a, b) => b.payment.createdAt - a.payment.createdAt);
    }

    /** Spread a refund over the student's paid payments (newest first). */
    async function refundAcross(studentId, semester, amount, reason) {
      const parts = refundable(studentId, semester);
      const total = parts.reduce((s, x) => s + x.left, 0);
      if (!Number.isInteger(amount) || amount <= 0) throw new AppError('VALIDATION', 'Refund amount must be a positive whole number.');
      if (amount > total) throw new AppError('VALIDATION', 'Refund cannot exceed the refundable balance of ' + U.money(total) + '.');
      let left = amount;
      const done = [];
      for (const x of parts) {
        if (!left) break;
        const chunk = Math.min(left, x.left);
        await gw.refund(x.payment.chargeId, chunk, reason);
        db.tx(() => {
          const p = get(x.payment.id);
          const refundedAmount = (p.refundedAmount || 0) + chunk;
          db.update('payments', p.id, {
            refundedAmount,
            history: pushHistory(p, p.status, 'Refunded ' + U.money(chunk) + ': ' + reason),
          });
          if (refundedAmount === p.amount) setStatus(p.id, 'refunded', 'Fully refunded');
        });
        done.push({ paymentId: x.payment.id, amount: chunk });
        left -= chunk;
      }
      return done;
    }

    /** Office: cancel a student's transport for the semester and refund money. */
    async function refundEnrollment(studentId, amount, reason) {
      app.requireRole('office');
      reason = String(reason || '').trim();
      if (reason.length < 3) throw new AppError('VALIDATION', 'Please give a reason for the refund.');
      const s = app.catalog.settings();
      const enr = app.catalog.enrollment(studentId, s.semesterCode);
      if (!enr || enr.status !== 'active') throw new AppError('NOT_REFUNDABLE', 'This student has no active paid transport this semester.');
      if (db.find('routeChanges', (r) => r.studentId === studentId && r.status === 'awaiting_payment')) {
        throw new AppError('NOT_REFUNDABLE', 'Cancel the student\'s pending route change first.');
      }
      const parts = await refundAcross(studentId, s.semesterCode, amount, reason);
      db.tx(() => {
        db.update('enrollments', enr.id, { status: 'refunded', refundedAt: app.now() });
        const pass = app.passes.activePass(studentId, s.semesterCode);
        if (pass) app.passes.revoke(pass.id, 'REFUNDED', 'Transport cancelled and refunded: ' + reason);
        db.filter('refundRequests', (r) => r.studentId === studentId && r.status === 'pending')
          .forEach((r) => db.update('refundRequests', r.id, { status: 'superseded', processedAt: app.now() }));
        db.insert('refundRecords', { id: U.uid('rfd'), studentId, semester: s.semesterCode, amount, reason, parts, by: app.actorLabel(), at: app.now(), kind: 'cancellation' });
        app.audit('TRANSPORT_REFUNDED', { student: studentActor(studentId).label, amount, reason });
      });
      return { amount, parts };
    }

    /** Office: pay out a pending credit (e.g. from moving to a cheaper route). */
    async function processRefundRequest(requestId) {
      app.requireRole('office');
      const rq = db.get('refundRequests', requestId);
      if (!rq || rq.status !== 'pending') throw new AppError('NOT_FOUND', 'No pending refund request found.');
      db.tx(() => db.update('refundRequests', rq.id, { status: 'processing' }));
      try {
        const parts = await refundAcross(rq.studentId, rq.semester, rq.amount, rq.reason);
        db.tx(() => {
          db.update('refundRequests', rq.id, { status: 'processed', processedAt: app.now(), processedBy: app.actorLabel() });
          db.insert('refundRecords', { id: U.uid('rfd'), studentId: rq.studentId, semester: rq.semester, amount: rq.amount, reason: rq.reason, parts, by: app.actorLabel(), at: app.now(), kind: 'credit' });
          app.audit('REFUND_PROCESSED', { student: studentActor(rq.studentId).label, amount: rq.amount });
        });
      } catch (e) {
        db.tx(() => db.update('refundRequests', rq.id, { status: 'pending' }));
        throw e;
      }
      return db.get('refundRequests', rq.id);
    }

    function forStudent(studentId) {
      return db.filter('payments', (p) => p.studentId === studentId).slice().sort((a, b) => b.createdAt - a.createdAt);
    }
    function receipt(id) { return db.get('receipts', id); }

    return {
      STATUS_LABEL, METHOD_LABEL, IN_FLIGHT, get, pay, reconcile, reconcileStale, handleWebhook, applyGatewayResult,
      verify, verifyAll, refundable, refundEnrollment, processRefundRequest, forStudent, receipt,
    };
  };
})();
