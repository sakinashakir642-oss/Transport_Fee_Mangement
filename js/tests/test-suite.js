/*
 * test-suite.js — automated tests for every scenario in Section 4 of the brief,
 * plus extra edge cases. Each test runs on a fresh in-memory copy of the system
 * with a manual clock, so results are repeatable and never touch real data.
 *
 * Runs in the browser (Developer tools → Automated tests) and in Node:
 *     node tools/run-tests.js
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  const U = TF.util;

  const T0 = new Date(2026, 8, 1, 10, 0, 0).getTime(); // 1 Sep 2026, 10:00 (fixed test clock)
  const CARD = { cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvc: '123', holder: 'Test Student' };

  async function makeApp(o) {
    o = o || {};
    const app = TF.createApp({
      persist: false, clock: new TF.ManualClock(T0), gatewayLatency: o.latency || (() => 0),
      config: { HASH_ITERATIONS: 20 },
    });
    await app.seed({
      students: o.students || 6, demo: false,
      startDate: '2026-08-18', endDate: '2026-12-20', dueDate: '2026-09-05',
      lateFee: o.lateFee || { type: 'per_day', amount: 100, cap: 3000, graceDays: 0 },
    });
    return app;
  }

  function office(app) { app.currentUser = app.auth.publicUser(app.db.find('users', (u) => u.role === 'office')); }
  function student(app, n) { return app.auth.students().sort((a, b) => a.rollNo.localeCompare(b.rollNo))[n || 0]; }
  function routeByCode(app, code) { return app.catalog.routes(true).find((r) => r.code === code); }
  function busFor(app, routeId) { return app.catalog.buses().find((b) => b.routeId === routeId); }

  function enroll(app, st, code, stopIdx) {
    const r = routeByCode(app, code);
    app.catalog.selectRoute(st.id, r.id, r.stops[stopIdx || 0].id);
    return r;
  }

  async function payNow(app, st, scenario, method) {
    const inv = app.catalog.getQuote(st.id);
    const res = await app.payments.pay({ studentId: st.id, invoiceId: inv.id, method: method || 'card', details: CARD, scenario: scenario || 'success' });
    return { inv, res };
  }

  function check(cond, msg) { if (!cond) throw new Error(msg); }
  function eq(actual, expected, label) {
    if (actual !== expected) throw new Error(label + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
  async function expectError(fn, code) {
    try { await fn(); } catch (e) {
      if (code && e.code !== code) throw new Error('Expected error ' + code + ' but got ' + e.code + ': ' + e.message);
      return e;
    }
    throw new Error('Expected error ' + (code || '') + ' but the call succeeded');
  }
  function chargesFor(app, st) { return app.gateway.charges(st.id); }
  function debited(app, st) { return app.gateway.startingBalance - app.gateway.balance(st.id); }

  const tests = [
    {
      id: 'TC-01', scenario: 1, title: 'Student pays the correct fee before the due date',
      expected: 'Payment Paid for exactly the route fee (no late fee), receipt generated, pass active and accepted on the route bus.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R1');
        const { inv, res } = await payNow(app, st);
        eq(res.outcome, 'succeeded', 'outcome');
        eq(inv.lateFee, 0, 'late fee'); eq(res.payment.amount, r.fee, 'amount');
        const rc = app.payments.receipt(res.payment.receiptId);
        check(rc && rc.no.startsWith('RCPT-'), 'receipt missing');
        const pass = app.passes.activePass(st.id);
        check(pass && pass.status === 'active', 'pass not active');
        const v = app.passes.validate(pass.token, busFor(app, r.id).id);
        eq(v.code, 'VALID', 'scan');
        eq(debited(app, st), r.fee, 'wallet debit');
        return 'Paid ' + U.money(res.payment.amount) + ', receipt ' + rc.no + ', pass ' + pass.serial + ' scanned VALID.';
      },
    },
    {
      id: 'TC-02', scenario: 2, title: 'Student pays after the due date (per-day rule: Rs 100/day, cap Rs 3,000)',
      expected: 'Paying 4 days late adds Rs 400; paying 60 days late is capped at Rs 3,000.',
      run: async () => {
        const app = await makeApp();
        const [a, b] = [student(app, 0), student(app, 1)];
        const r = enroll(app, a, 'R2'); enroll(app, b, 'R2');
        app.clock.set(new Date(2026, 8, 9, 12, 0).getTime()); // due 5 Sep → 4 days late
        const x = await payNow(app, a);
        eq(x.inv.lateFee, 400, 'late fee after 4 days'); eq(x.res.payment.amount, r.fee + 400, 'total');
        app.clock.set(new Date(2026, 10, 4, 12, 0).getTime()); // 60 days late
        const y = await payNow(app, b);
        eq(y.inv.lateFee, 3000, 'capped late fee');
        const rc = app.payments.receipt(x.res.payment.receiptId);
        eq(rc.lateFee, 400, 'receipt late fee');
        return '4 days late: ' + U.money(x.inv.lateFee) + ' (total ' + U.money(x.res.payment.amount) + '); 60 days late: ' + U.money(y.inv.lateFee) + ' (cap applied). Receipt shows late fee.';
      },
    },
    {
      id: 'TC-03', scenario: 2, title: 'Late fee follows the office\'s rule (flat Rs 1,500 with 2 grace days)',
      expected: 'No late fee inside the grace period; exactly Rs 1,500 after it.',
      run: async () => {
        const app = await makeApp({ lateFee: { type: 'flat', amount: 1500, cap: 0, graceDays: 2 } });
        const [a, b] = [student(app, 0), student(app, 1)];
        enroll(app, a, 'R3'); enroll(app, b, 'R3');
        app.clock.set(new Date(2026, 8, 7, 18, 0).getTime()); // 2 days after due: still in grace
        eq(app.catalog.getQuote(a.id).lateFee, 0, 'within grace');
        app.clock.set(new Date(2026, 8, 8, 9, 0).getTime());
        eq(app.catalog.getQuote(b.id).lateFee, 1500, 'after grace');
        return 'Within grace: Rs 0. After grace: ' + U.money(1500) + '. Rule text: "' + app.catalog.describeLateRule() + '"';
      },
    },
    {
      id: 'TC-04', scenario: 3, title: 'Gateway deducts money then times out; bank confirms later (constraint A)',
      expected: 'Status "awaiting confirmation", no pass; retry does not charge again; after confirmation: Paid once, pass active, wallet debited exactly once.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R1');
        const { inv, res } = await payNow(app, st, 'timeout_after_debit');
        eq(res.outcome, 'pending', 'first outcome');
        eq(res.payment.status, 'pending_confirmation', 'status');
        check(!app.passes.activePass(st.id), 'pass must not be active while pending');
        eq(app.catalog.enrollment(st.id).status, 'unpaid', 'student not marked paid');
        eq(debited(app, st), r.fee, 'money held once');
        const again = await app.payments.pay({ studentId: st.id, invoiceId: inv.id, method: 'card', details: CARD, scenario: 'success' });
        eq(again.outcome, 'duplicate_request', 'retry blocked');
        eq(again.payment.id, res.payment.id, 'same payment returned');
        app.clock.advance(app.config.GATEWAY_CONFIRM_DELAY_MS + 1000);
        await app.tick();
        const p = app.payments.get(res.payment.id);
        eq(p.status, 'succeeded', 'final status'); eq(p.confirmSource, 'webhook', 'confirmed by');
        check(app.passes.activePass(st.id), 'pass active after confirmation');
        eq(chargesFor(app, st).length, 1, 'gateway charges'); eq(debited(app, st), r.fee, 'total debited');
        return 'Pending → Paid via signed webhook; 1 gateway charge; debited ' + U.money(debited(app, st)) + ' once; retry returned the same payment.';
      },
    },
    {
      id: 'TC-05', scenario: 3, title: 'Gateway deducts money, times out, then the bank reverses it',
      expected: 'Never marked paid; status becomes Reversed; wallet restored; student can pay again and is charged only once in total.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R4');
        const first = await payNow(app, st, 'timeout_reversal');
        eq(first.res.outcome, 'pending', 'first outcome');
        await app.payments.reconcile(first.res.payment.id); // bank still says pending
        eq(app.payments.get(first.res.payment.id).status, 'pending_confirmation', 'still pending after early reconcile');
        check(!app.passes.activePass(st.id), 'no pass while pending');
        app.clock.advance(app.config.GATEWAY_CONFIRM_DELAY_MS + 1000);
        await app.tick();
        eq(app.payments.get(first.res.payment.id).status, 'reversed', 'reversed');
        eq(debited(app, st), 0, 'money returned');
        check(!app.passes.activePass(st.id), 'still no pass');
        const second = await payNow(app, st, 'success');
        eq(second.res.outcome, 'succeeded', 'second attempt');
        check(second.res.payment.idempotencyKey !== first.res.payment.idempotencyKey, 'new attempt uses a new key');
        eq(debited(app, st), r.fee, 'charged once in total');
        return 'Reversed → wallet back to full; new attempt (key ' + second.res.payment.idempotencyKey.split('-').pop() + ') paid; net debit ' + U.money(debited(app, st)) + '.';
      },
    },
    {
      id: 'TC-06', scenario: 3, title: 'Request lost before reaching the bank (timeout, no debit)',
      expected: 'Pending, then Failed after the grace period with no money taken; invoice can be paid again.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        enroll(app, st, 'R5');
        const { res } = await payNow(app, st, 'timeout_before_debit');
        eq(res.outcome, 'pending', 'outcome');
        await app.payments.reconcile(res.payment.id);
        eq(app.payments.get(res.payment.id).status, 'pending_confirmation', 'not failed too early');
        app.clock.advance(app.config.NOT_FOUND_GRACE_MS + 1000);
        await app.tick();
        eq(app.payments.get(res.payment.id).status, 'failed', 'failed after grace');
        eq(debited(app, st), 0, 'no money taken');
        const again = await payNow(app, st);
        eq(again.res.outcome, 'succeeded', 'can pay again');
        return 'Pending → Failed after ' + app.config.NOT_FOUND_GRACE_MS / 1000 + ' s grace; Rs 0 taken; retry paid normally.';
      },
    },
    {
      id: 'TC-07', scenario: 4, title: 'Student clicks "Pay" twice quickly',
      expected: 'Two simultaneous requests → one payment and one gateway charge; the second request gets the same payment back.',
      run: async () => {
        const app = await makeApp({ latency: () => 15 });
        const st = student(app);
        const r = enroll(app, st, 'R2');
        const inv = app.catalog.getQuote(st.id);
        const req = { studentId: st.id, invoiceId: inv.id, method: 'card', details: CARD, scenario: 'success' };
        const [a, b] = await Promise.all([app.payments.pay(req), app.payments.pay(req)]);
        const outcomes = [a.outcome, b.outcome].sort();
        eq(outcomes.join(','), 'duplicate_request,succeeded', 'outcomes');
        eq(a.payment.id, b.payment.id, 'same payment');
        eq(app.payments.forStudent(st.id).length, 1, 'payments recorded');
        eq(chargesFor(app, st).length, 1, 'gateway charges');
        eq(debited(app, st), r.fee, 'debited once');
        return '2 clicks → 1 payment, 1 gateway charge, debited ' + U.money(r.fee) + ' once.';
      },
    },
    {
      id: 'TC-08', scenario: 4, title: 'Gateway idempotency: same key sent twice never debits twice',
      expected: 'Second charge with the same idempotency key returns the first charge (replay) and the balance is unchanged.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const req = { idempotencyKey: 'test-key-1', payerId: st.id, amount: 1000, method: 'card', scenario: 'success' };
        const one = await app.gateway.charge(req);
        const two = await app.gateway.charge(req);
        eq(two.chargeId, one.chargeId, 'same charge'); eq(two.replay, true, 'replay flag'); eq(debited(app, st), 1000, 'debited once');
        return 'Replay returned ' + one.chargeId + '; debited Rs 1,000 once.';
      },
    },
    {
      id: 'TC-09', scenario: 5, title: 'Route change mid-semester to a dearer route (constraint B)',
      expected: 'Difference = round(newFee×rem/total) − round(oldFee×rem/total); after paying it the old pass is REVOKED and the new pass is VALID on the new route.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r1 = enroll(app, st, 'R1'); // 32,000
        await payNow(app, st);
        const oldPass = app.passes.activePass(st.id);
        app.clock.set(new Date(2026, 9, 19, 9, 0).getTime()); // 19 Oct 2026
        const r3 = routeByCode(app, 'R3'); // 40,000
        const total = U.diffDays('2026-08-18', '2026-12-20') + 1; // 125
        const rem = U.diffDays('2026-10-19', '2026-12-20') + 1;   // 63
        const expected = Math.round((r3.fee * rem) / total) - Math.round((r1.fee * rem) / total);
        const q = app.changes.quote(st.id, r3.id, r3.stops[1].id);
        eq(q.totalDays, total, 'total days'); eq(q.remainingDays, rem, 'remaining days'); eq(q.difference, expected, 'difference');
        const req = app.changes.request(st.id, r3.id, r3.stops[1].id);
        eq(req.invoice.total, expected, 'invoice amount'); eq(req.invoice.lateFee, 0, 'no late fee on difference');
        eq(app.passes.validate(oldPass.token, busFor(app, r1.id).id).code, 'VALID', 'old pass valid until paid');
        const res = await app.payments.pay({ studentId: st.id, invoiceId: req.invoice.id, method: 'wallet', details: { phone: '03001234567', otp: '123456' } });
        eq(res.outcome, 'succeeded', 'difference paid');
        const v1 = app.passes.validate(oldPass.token, busFor(app, r1.id).id);
        eq(v1.code, 'REVOKED', 'old pass');
        const newPass = app.passes.activePass(st.id);
        eq(app.passes.validate(newPass.token, busFor(app, r3.id).id).code, 'VALID', 'new pass on new route');
        eq(app.passes.validate(newPass.token, busFor(app, r1.id).id).code, 'WRONG_ROUTE', 'new pass on old route');
        return rem + '/' + total + ' days left; difference ' + U.money(expected) + ' paid; old pass REVOKED ("' + v1.reason.slice(0, 45) + '…"), new pass VALID on ' + r3.code + '.';
      },
    },
    {
      id: 'TC-10', scenario: 5, title: 'Route change to a cheaper route creates a fair refund',
      expected: 'Switch happens immediately, old pass rejected, credit = round(oldFee×rem/total) − round(newFee×rem/total) refunded to the student by the office.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r3 = enroll(app, st, 'R3'); // 40,000
        await payNow(app, st);
        const oldPass = app.passes.activePass(st.id);
        app.clock.set(new Date(2026, 10, 3, 9, 0).getTime());
        const r5 = routeByCode(app, 'R5'); // 26,000
        const q = app.changes.quote(st.id, r5.id, r5.stops[0].id);
        const credit = q.credit - q.charge;
        const res = app.changes.request(st.id, r5.id, r5.stops[0].id);
        eq(res.completed, true, 'immediate'); eq(res.refund.amount, credit, 'refund amount');
        eq(app.passes.validate(oldPass.token, busFor(app, r3.id).id).code, 'REVOKED', 'old pass');
        eq(app.passes.validate(app.passes.activePass(st.id).token, busFor(app, r5.id).id).code, 'VALID', 'new pass');
        const before = app.gateway.balance(st.id);
        office(app);
        await app.payments.processRefundRequest(res.refund.id);
        eq(app.gateway.balance(st.id) - before, credit, 'refunded to wallet');
        return 'Credit ' + U.money(credit) + ' (' + q.remainingDays + '/' + q.totalDays + ' days) refunded via gateway; old pass REVOKED, new pass VALID.';
      },
    },
    {
      id: 'TC-11', scenario: 6, title: 'Expired pass shown on a bus',
      expected: 'Rejected with reason "Pass expired on …".',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R1');
        await payNow(app, st);
        const pass = app.passes.activePass(st.id);
        app.clock.set(new Date(2026, 11, 21, 8, 0).getTime()); // day after semester end
        const v = app.passes.validate(pass.token, busFor(app, r.id).id);
        eq(v.valid, false, 'valid'); eq(v.code, 'EXPIRED', 'code');
        return 'Rejected: ' + v.title + ' — ' + v.reason;
      },
    },
    {
      id: 'TC-12', scenario: 6, title: 'Fake / altered pass shown on a bus',
      expected: 'A pass whose data was edited (e.g. route changed) and a random code are both rejected with a clear reason.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R1');
        await payNow(app, st);
        const pass = app.passes.activePass(st.id);
        const [, payload, sig] = pass.token.split('.');
        const data = JSON.parse(U.b64urlDecode(payload));
        data.rt = routeByCode(app, 'R3').id; // try to ride another route
        const forged = 'TFP1.' + U.b64urlEncode(JSON.stringify(data)) + '.' + sig;
        const bus = busFor(app, routeByCode(app, 'R3').id).id;
        const v1 = app.passes.validate(forged, bus);
        eq(v1.code, 'FORGED', 'tampered');
        const v2 = app.passes.validate('HELLO-I-AM-A-PASS', bus);
        eq(v2.code, 'INVALID', 'random');
        const v3 = app.passes.validate('TFP1.' + payload + '.' + '0'.repeat(32), busFor(app, r.id).id);
        eq(v3.code, 'FORGED', 'bad signature');
        return 'Tampered: "' + v1.title + '"; random text: "' + v2.title + '"; wrong signature: "' + v3.title + '".';
      },
    },
    {
      id: 'TC-13', scenario: 6, title: 'Pass for another route shown on a bus',
      expected: 'Rejected with reason naming the pass route and the bus route.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        enroll(app, st, 'R2');
        await payNow(app, st);
        const v = app.passes.validate(app.passes.activePass(st.id).token, busFor(app, routeByCode(app, 'R5').id).id);
        eq(v.code, 'WRONG_ROUTE', 'code');
        check(/R2/.test(v.reason) && /R5/.test(v.reason), 'reason names both routes');
        return 'Rejected: ' + v.reason;
      },
    },
    {
      id: 'TC-14', scenario: 7, title: 'Login with an unregistered roll number or a wrong password',
      expected: 'Both fail with the identical message "Invalid roll number or password." (no hint which part was wrong).',
      run: async () => {
        const app = await makeApp();
        const e1 = await expectError(() => app.auth.login('student', '99K-9999', 'Student@123'), 'INVALID_CREDENTIALS');
        const e2 = await expectError(() => app.auth.login('student', student(app).rollNo, 'wrong-pass1'), 'INVALID_CREDENTIALS');
        eq(e1.message, e2.message, 'same message');
        const ok = app.auth.login('student', student(app).rollNo.toLowerCase(), 'Student@123');
        check(ok && !ok.hash && !ok.salt, 'login works and does not return the hash');
        return 'Both: "' + e1.message + '". Correct login works; password hash never returned.';
      },
    },
    {
      id: 'TC-15', scenario: 7, title: 'Repeated failed logins are limited',
      expected: 'After 5 failures the ID is locked for 15 minutes (even the right password is refused, also for unregistered IDs); works again after the lock.',
      run: async () => {
        const app = await makeApp();
        const roll = student(app).rollNo;
        for (let i = 0; i < 4; i++) await expectError(() => app.auth.login('student', roll, 'bad-pass' + i), 'INVALID_CREDENTIALS');
        const e5 = await expectError(() => app.auth.login('student', roll, 'bad-pass5'), 'LOCKED');
        await expectError(() => app.auth.login('student', roll, 'Student@123'), 'LOCKED');
        for (let i = 0; i < 5; i++) { try { app.auth.login('student', '99K-0001', 'x' + i); } catch (e) { /* expected */ } }
        await expectError(() => app.auth.login('student', '99K-0001', 'x'), 'LOCKED');
        app.clock.advance(app.config.LOGIN_LOCK_MS + 1000);
        check(app.auth.login('student', roll, 'Student@123'), 'login after lock');
        return '5th failure → "' + e5.message + '"; unregistered ID locked the same way; login OK after 15 min.';
      },
    },
    {
      id: 'TC-16', scenario: 8, title: 'Office changes a route\'s fee while a student is paying',
      expected: 'Student is charged the locked quote amount (fee at "Proceed to payment"); new quotes after expiry use the new fee.',
      run: async () => {
        const app = await makeApp({ latency: () => 10 });
        const st = student(app);
        const r = enroll(app, st, 'R1');
        const oldFee = r.fee;
        const inv = app.catalog.getQuote(st.id);
        const paying = app.payments.pay({ studentId: st.id, invoiceId: inv.id, method: 'card', details: CARD });
        office(app);
        app.catalog.saveRoute(Object.assign({}, r, { fee: oldFee + 4000 })); // fee changes mid-payment
        app.currentUser = null;
        const res = await paying;
        eq(res.outcome, 'succeeded', 'outcome'); eq(res.payment.amount, oldFee, 'charged amount');
        eq(debited(app, st), oldFee, 'gateway amount');
        // A second student who quoted before the change but pays after it (within 15 min) also keeps the quote.
        const st2 = student(app, 1);
        enroll(app, st2, 'R2');
        const r2 = routeByCode(app, 'R2');
        const r2NewFee = r2.fee + 1000;
        const q2 = app.catalog.getQuote(st2.id);
        office(app); app.catalog.saveRoute(Object.assign({}, r2, { fee: r2NewFee })); app.currentUser = null;
        app.clock.advance(5 * 60000);
        eq(app.catalog.getQuote(st2.id).id, q2.id, 'quote kept within 15 min');
        app.clock.advance(11 * 60000);
        const q3 = app.catalog.getQuote(st2.id);
        eq(q3.baseFee, r2NewFee, 'new quote uses new fee');
        eq(q2.baseFee, r2NewFee - 1000, 'old quote kept old fee');
        return 'Charged ' + U.money(res.payment.amount) + ' (locked) although fee became ' + U.money(oldFee + 4000) + '; expired quote re-priced to ' + U.money(q3.baseFee) + '.';
      },
    },
    {
      id: 'TC-17', scenario: 9, title: '200 students pay in the first hour (load)',
      expected: 'All 200 payments succeed, 0 double charges, total collected = sum of fees, p95 response time under 2 s.',
      run: async () => {
        const r = await TF.runLoadTest({ students: 200, arrivalWindowMs: 1500, latencyMin: 20, latencyMax: 120 });
        eq(r.succeeded, 200, 'succeeded'); eq(r.doubleCharges, 0, 'double charges');
        eq(r.collected, r.expectedTotal, 'collected');
        check(r.p95 < 2000, 'p95 ' + r.p95 + ' ms');
        return '200/200 paid, 0 double charges; avg ' + r.avg + ' ms, p95 ' + r.p95 + ' ms, max ' + r.max + ' ms, ' + r.throughput + ' payments/s.';
      },
    },
    {
      id: 'TC-18', scenario: null, title: 'Declined payment',
      expected: 'Payment Failed, no money taken, no pass; student can retry successfully.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        enroll(app, st, 'R1');
        const { res } = await payNow(app, st, 'decline');
        eq(res.outcome, 'failed', 'outcome'); eq(debited(app, st), 0, 'debit');
        check(!app.passes.activePass(st.id), 'no pass');
        eq((await payNow(app, st)).res.outcome, 'succeeded', 'retry');
        return 'Declined → Failed, Rs 0 taken; retry paid.';
      },
    },
    {
      id: 'TC-19', scenario: null, title: 'Webhook with a forged signature is ignored',
      expected: 'A fake "charge.succeeded" webhook does not mark the student as paid.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        enroll(app, st, 'R1');
        const { res } = await payNow(app, st, 'timeout_before_debit');
        const fake = JSON.stringify({ type: 'charge.succeeded', merchantKey: res.payment.idempotencyKey, amount: res.payment.amount, chargeId: 'ch_fake' });
        const out = await app.payments.handleWebhook({ payload: fake, signature: 'f'.repeat(64) });
        eq(out.accepted, false, 'accepted');
        eq(app.payments.get(res.payment.id).status, 'pending_confirmation', 'still pending');
        eq(app.catalog.enrollment(st.id).status, 'unpaid', 'not paid');
        return 'Forged webhook rejected; payment stays pending, student not marked paid.';
      },
    },
    {
      id: 'TC-20', scenario: null, title: 'Late capture for an already-settled fee is auto-refunded',
      expected: 'If money arrives for an invoice that was already paid, the extra payment is marked Duplicate and refunded automatically.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R1');
        const { inv, res } = await payNow(app, st, 'timeout_before_debit');
        app.clock.advance(app.config.NOT_FOUND_GRACE_MS + 1000);
        await app.payments.reconcile(res.payment.id); // → failed (no record)
        await payNow(app, st); // paid with a 2nd attempt
        // Simulate the lost first request finally reaching the bank:
        const late = await app.gateway.charge({ idempotencyKey: res.payment.idempotencyKey, payerId: st.id, amount: inv.total, scenario: 'success' });
        await app.tick();
        const p = app.payments.get(res.payment.id);
        eq(p.status, 'duplicate', 'status'); eq(p.refundedAmount, inv.total, 'refunded');
        eq(debited(app, st), r.fee, 'net debit is one fee');
        return 'Late charge ' + late.chargeId + ' → Duplicate, auto-refunded ' + U.money(inv.total) + '; student net debit ' + U.money(r.fee) + '.';
      },
    },
    {
      id: 'TC-21', scenario: null, title: 'Office refund cancels the pass',
      expected: 'Refund returns money through the gateway and the pass is immediately rejected on the bus.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        const r = enroll(app, st, 'R4');
        await payNow(app, st);
        const pass = app.passes.activePass(st.id);
        office(app);
        await app.payments.refundEnrollment(st.id, 20000, 'Student withdrew from transport');
        eq(debited(app, st), r.fee - 20000, 'net debit');
        eq(app.passes.validate(pass.token, busFor(app, r.id).id).code, 'REVOKED', 'pass');
        eq(app.catalog.enrollment(st.id).status, 'refunded', 'enrollment');
        return 'Refunded Rs 20,000; pass REVOKED; enrollment marked refunded.';
      },
    },
    {
      id: 'TC-22', scenario: null, title: 'Sign-up validation and role checks',
      expected: 'Bad roll number, weak password and duplicate roll number are rejected; a student cannot change fees.',
      run: async () => {
        const app = await makeApp();
        await expectError(() => app.auth.register({ rollNo: '2024-1', name: 'Test User', email: 'a@b.co', password: 'Passw0rd!' }), 'VALIDATION');
        await expectError(() => app.auth.register({ rollNo: '25K-0001', name: 'Test User', email: 'a@b.co', password: 'short' }), 'VALIDATION');
        app.auth.register({ rollNo: '25k-0001', name: 'Test User', email: 'a@b.co', password: 'Passw0rd1' });
        await expectError(() => app.auth.register({ rollNo: '25K-0001', name: 'Test User', email: 'a@b.co', password: 'Passw0rd1' }), 'ALREADY_REGISTERED');
        app.currentUser = app.auth.findStudentByRoll('25K-0001');
        const r = routeByCode(app, 'R1');
        await expectError(() => app.catalog.saveRoute(Object.assign({}, r, { fee: 1 })), 'FORBIDDEN');
        return 'Invalid inputs rejected; duplicate roll rejected; student blocked from office action (FORBIDDEN).';
      },
    },
    {
      id: 'TC-23', scenario: null, title: 'Route-wise paid / unpaid list and defaulters report',
      expected: 'Roster shows each student\'s status; defaulters after the due date include accrued late fee.',
      run: async () => {
        const app = await makeApp();
        const [a, b, c] = [student(app, 0), student(app, 1), student(app, 2)];
        const r = enroll(app, a, 'R1'); enroll(app, b, 'R1'); enroll(app, c, 'R2');
        await payNow(app, a);
        const roster = app.reports.roster(r.id);
        eq(roster.length, 2, 'roster size');
        eq(roster.find((x) => x.studentId === a.id).status, 'paid', 'a paid');
        eq(roster.find((x) => x.studentId === b.id).status, 'unpaid', 'b unpaid');
        app.clock.set(new Date(2026, 8, 10, 12, 0).getTime()); // 5 days late
        const d = app.reports.defaulters();
        eq(d.length, 2, 'defaulters'); eq(d[0].lateFee, 500, 'accrued late fee');
        const col = app.reports.collection();
        eq(col.gross, r.fee, 'collection');
        return 'Roster: 1 paid, 1 unpaid. Defaulters: 2 with ' + U.money(500) + ' accrued each. Collected ' + U.money(col.gross) + '.';
      },
    },
    {
      id: 'TC-24', scenario: null, title: 'Backup and restore (maintenance)',
      expected: 'A backup restores every payment and pass exactly; a damaged file is refused without changing data; students cannot download backups.',
      run: async () => {
        const app = await makeApp();
        const st = student(app);
        enroll(app, st, 'R1');
        await payNow(app, st);
        office(app);
        const backup = app.exportBackup();
        const st2 = student(app, 1);
        enroll(app, st2, 'R2');
        await payNow(app, st2); // happens after the backup
        eq(app.db.all('payments').length, 2, 'payments before restore');
        await expectError(() => app.importBackup('{"format":"tfps-backup","version":1,"db":{}}'), 'BAD_BACKUP');
        eq(app.db.all('payments').length, 2, 'unchanged after bad file');
        const r = app.importBackup(backup);
        eq(app.db.all('payments').length, 1, 'payments after restore');
        check(app.passes.activePass(st.id) && !app.passes.activePass(st2.id), 'passes match the backup');
        eq(app.gateway.balance(st2.id), app.gateway.startingBalance, 'gateway ledger restored too');
        app.currentUser = app.auth.findStudentByRoll(st.rollNo);
        await expectError(() => app.exportBackup(), 'FORBIDDEN');
        return 'Backup ' + Math.round(backup.length / 1024) + ' KB restored (' + r.payments + ' payment); damaged file refused; student blocked.';
      },
    },
  ];

  /** Run all tests; onResult is called after each one. */
  async function runAll(onResult) {
    const results = [];
    for (const t of tests) {
      const started = Date.now();
      let r;
      try {
        const actual = await t.run();
        r = { id: t.id, scenario: t.scenario, title: t.title, expected: t.expected, actual, pass: true, ms: Date.now() - started };
      } catch (e) {
        r = { id: t.id, scenario: t.scenario, title: t.title, expected: t.expected, actual: 'FAILED: ' + (e && e.message), pass: false, ms: Date.now() - started };
      }
      results.push(r);
      if (onResult) onResult(r, results.length, tests.length);
    }
    return results;
  }

  /* ============================== load test ============================== */

  /**
   * Simulates N students paying at the start of the semester. Each student gets a
   * fresh quote and pays; arrivals are spread randomly over arrivalWindowMs
   * (compressed "first hour"). Measures end-to-end response time of each payment.
   */
  async function runLoadTest(o) {
    o = Object.assign({ students: 200, arrivalWindowMs: 3000, latencyMin: 50, latencyMax: 300, timeoutRate: 0 }, o || {});
    const lat = () => o.latencyMin + Math.floor(Math.random() * (o.latencyMax - o.latencyMin + 1));
    const app = TF.createApp({ persist: false, clock: new TF.ManualClock(T0), gatewayLatency: lat, config: { HASH_ITERATIONS: 5 } });
    const realNow = () => (globalThis.performance ? performance.now() : Date.now());
    // The simulated clock follows real time during the run.
    const base = realNow();
    app.clock = { now: () => T0 + Math.round(realNow() - base), isShifted: () => false };
    app.gateway.now = app.now;
    await app.seed({ students: o.students, demo: false, startDate: '2026-08-18', endDate: '2026-12-20', dueDate: '2026-09-05' });
    const routes = app.catalog.routes();
    const students = app.auth.students();
    let expectedTotal = 0;
    students.forEach((st, i) => {
      const r = routes[i % routes.length];
      app.catalog.selectRoute(st.id, r.id, r.stops[i % r.stops.length].id);
      expectedTotal += r.fee;
    });
    const times = [];
    let succeeded = 0, failed = 0, pending = 0, maxLag = 0, done = 0;
    let lagTimer = null, lastBeat = realNow();
    if (typeof setInterval === 'function') {
      lagTimer = setInterval(() => { const t = realNow(); maxLag = Math.max(maxLag, t - lastBeat - 20); lastBeat = t; }, 20);
    }
    const t0 = realNow();
    const jobs = students.map((st, i) => (async () => {
      await U.sleep(Math.floor(Math.random() * o.arrivalWindowMs));
      const s = realNow();
      try {
        const inv = app.catalog.getQuote(st.id);
        const scenario = Math.random() < o.timeoutRate ? 'timeout_after_debit' : 'success';
        const res = await app.payments.pay({ studentId: st.id, invoiceId: inv.id, method: ['card', 'wallet', 'raast'][i % 3], details: i % 3 === 0 ? CARD : i % 3 === 1 ? { phone: '03001234567', otp: '123456' } : { approved: true }, scenario });
        if (res.outcome === 'succeeded') succeeded++; else if (res.outcome === 'pending') pending++; else failed++;
      } catch (e) { failed++; }
      times.push(Math.round(realNow() - s));
      done++;
      if (o.onProgress) o.onProgress(done, students.length);
    })());
    await Promise.all(jobs);
    const wall = realNow() - t0;
    if (lagTimer) clearInterval(lagTimer);
    if (pending) {
      app.clock = { now: () => T0 + 10 * 60000 + Math.round(realNow() - base), isShifted: () => false };
      await app.tick();
      succeeded += app.db.filter('payments', (p) => p.status === 'succeeded').length - succeeded;
    }
    const sorted = times.slice().sort((a, b) => a - b);
    const charges = app.gateway.charges();
    const perStudent = {};
    charges.filter((c) => ['captured', 'held'].includes(c.status)).forEach((c) => { perStudent[c.payerId] = (perStudent[c.payerId] || 0) + 1; });
    const collected = app.db.filter('payments', (p) => p.status === 'succeeded').reduce((s, p) => s + p.amount, 0);
    return {
      students: students.length, succeeded, failed, pendingAtEnd: app.db.filter('payments', (p) => app.payments.IN_FLIGHT.includes(p.status)).length,
      doubleCharges: Object.values(perStudent).filter((n) => n > 1).length,
      gatewayCharges: charges.length, collected, expectedTotal,
      avg: Math.round(times.reduce((s, t) => s + t, 0) / Math.max(1, times.length)),
      p50: U.percentile(sorted, 50), p95: U.percentile(sorted, 95), p99: U.percentile(sorted, 99), max: sorted[sorted.length - 1] || 0,
      wallMs: Math.round(wall), throughput: Math.round((students.length / (wall / 1000)) * 10) / 10,
      maxEventLoopLagMs: Math.max(0, Math.round(maxLag)), histogram: histogram(sorted), latency: [o.latencyMin, o.latencyMax],
    };
  }

  function histogram(sorted) {
    if (!sorted.length) return [];
    const max = sorted[sorted.length - 1];
    const step = Math.max(10, Math.ceil(max / 10 / 10) * 10);
    const bins = [];
    for (let lo = 0; lo <= max; lo += step) bins.push({ from: lo, to: lo + step, count: sorted.filter((t) => t >= lo && t < lo + step).length });
    return bins;
  }

  TF.tests = { list: tests, runAll, T0 };
  TF.runLoadTest = runLoadTest;
})();
