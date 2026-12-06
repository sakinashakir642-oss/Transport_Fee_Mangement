/*
 * gateway.js — "PayFake Sandbox", a mock payment service (card / mobile wallet / Raast QR).
 *
 * No real money is ever involved. Each student has a sandbox wallet (starting balance
 * Rs 150,000) so the demo can show exactly how much was deducted.
 *
 * The gateway keeps its own ledger in a separate store (the "bank side"). Our
 * transport system can only learn the truth through:
 *   1. the response to charge()         (may be lost: timeout)
 *   2. signed webhooks (pullWebhooks)  (delivered later)
 *   3. query(idempotencyKey)            (reconciliation)
 *
 * Idempotency: a charge request carries the merchant's idempotency key. A second
 * request with the same key NEVER debits again; it just returns the first charge.
 *
 * Sandbox behaviours (selectable in the UI to demonstrate constraint A):
 *   success              debit + capture, immediate response
 *   decline              issuer declines, no debit
 *   timeout_after_debit  money is deducted (held) but the response times out;
 *                        the bank confirms the capture `confirmDelayMs` later
 *   timeout_reversal     money is deducted (held), response times out, then the
 *                        bank reverses it `confirmDelayMs` later (money returned)
 *   timeout_before_debit the request is lost before reaching the bank: nothing happens
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  const { AppError } = TF.util;

  const SCENARIOS = {
    success: 'Normal — payment succeeds',
    decline: 'Declined by bank/issuer',
    timeout_after_debit: 'Money deducted, then timeout (bank confirms later)',
    timeout_reversal: 'Money deducted, then timeout (bank reverses later)',
    timeout_before_debit: 'Timeout before bank received request',
  };

  class MockGateway {
    constructor(opts) {
      this.store = opts.store;
      this.now = opts.now;
      this.latency = opts.latency || (() => 0);
      this.confirmDelayMs = opts.confirmDelayMs || 20000;
      this.startingBalance = opts.startingBalance || 150000;
    }

    init(webhookSecret) {
      if (!this.store.data.meta) this.store.setMeta({ webhookSecret, createdAt: this.now() });
    }
    get secret() { return (this.store.data.meta || {}).webhookSecret || ''; }

    _delay() {
      const ms = this.latency();
      return ms > 0 ? TF.util.sleep(ms) : Promise.resolve();
    }

    _account(payerId) {
      let a = this.store.get('accounts', payerId);
      if (!a) a = this.store.insert('accounts', { id: payerId, balance: this.startingBalance, createdAt: this.now() });
      return a;
    }

    balance(payerId) {
      this.store.refreshIfStale();
      const a = this.store.get('accounts', payerId);
      return a ? a.balance : this.startingBalance;
    }

    ledger(payerId) {
      this.store.refreshIfStale();
      return this.store.filter('ledger', (l) => l.payerId === payerId).slice().reverse();
    }

    _move(payerId, delta, type, chargeId, note) {
      const a = this._account(payerId);
      const balance = a.balance + delta;
      this.store.update('accounts', payerId, { balance });
      this.store.insert('ledger', {
        id: TF.util.uid('led'), payerId, type, amount: delta, balance, chargeId, note: note || '', at: this.now(),
      });
    }

    _emit(type, ch, extra) {
      const body = Object.assign({
        id: TF.util.uid('evt'), type, chargeId: ch.id, merchantKey: ch.merchantKey,
        amount: ch.amount, status: this._publicStatus(ch.status), at: this.now(),
      }, extra || {});
      const payload = JSON.stringify(body);
      this.store.insert('outbox', {
        id: body.id, payload, signature: TF.crypto.hmacSha256(this.secret, payload),
        deliverAt: this.now(), delivered: false,
      });
    }

    _publicStatus(s) { return s === 'held' ? 'pending' : s; }

    _view(ch, replay) {
      return {
        status: this._publicStatus(ch.status), chargeId: ch.id, amount: ch.amount,
        refunded: ch.refunded || 0, reason: ch.reason || '', method: ch.method, replay: !!replay,
      };
    }

    /** Charge the payer. Resolves with a result or rejects with GATEWAY_TIMEOUT. */
    async charge(req) {
      if (!req || !req.idempotencyKey) throw new AppError('GW_BAD_REQUEST', 'Missing idempotency key');
      if (!Number.isInteger(req.amount) || req.amount <= 0) throw new AppError('GW_BAD_REQUEST', 'Invalid amount');
      await this._delay(); // request travelling to the bank
      const outcome = this.store.tx(() => {
        const existing = this.store.find('charges', (c) => c.merchantKey === req.idempotencyKey);
        if (existing) return { charge: existing, replay: true, timeout: existing.status === 'held' };
        const scenario = req.scenario || 'success';
        if (scenario === 'timeout_before_debit') return { timeout: true };
        const base = {
          id: TF.util.uid('ch'), merchantKey: req.idempotencyKey, payerId: req.payerId, amount: req.amount,
          method: req.method || 'card', description: req.description || '', createdAt: this.now(), refunded: 0,
        };
        if (scenario === 'decline') {
          return { charge: this.store.insert('charges', Object.assign(base, { status: 'declined', reason: 'Declined by issuer (sandbox)' })) };
        }
        const acct = this._account(req.payerId);
        if (acct.balance < req.amount) {
          return { charge: this.store.insert('charges', Object.assign(base, { status: 'declined', reason: 'Insufficient funds in sandbox wallet' })) };
        }
        const ch = this.store.insert('charges', Object.assign(base, { status: scenario === 'success' ? 'captured' : 'held' }));
        this._move(req.payerId, -req.amount, 'debit', ch.id, req.description);
        if (scenario === 'success') {
          this._emit('charge.succeeded', ch);
          return { charge: ch };
        }
        this.store.insert('scheduled', {
          id: TF.util.uid('job'), chargeId: ch.id, action: scenario === 'timeout_reversal' ? 'reverse' : 'capture',
          at: this.now() + this.confirmDelayMs, done: false,
        });
        return { charge: ch, timeout: true };
      });
      await this._delay(); // response travelling back
      if (outcome.timeout) throw new AppError('GATEWAY_TIMEOUT', 'The payment service did not respond in time.');
      return this._view(outcome.charge, outcome.replay);
    }

    /** Look up a charge by the merchant's idempotency key (reconciliation). */
    async query(idempotencyKey) {
      await this._delay();
      this.store.refreshIfStale();
      const ch = this.store.find('charges', (c) => c.merchantKey === idempotencyKey);
      return ch ? this._view(ch) : { status: 'not_found' };
    }

    /** Refund all or part of a captured charge. */
    async refund(chargeId, amount, reason) {
      await this._delay();
      const res = this.store.tx(() => {
        const ch = this.store.get('charges', chargeId);
        if (!ch) throw new AppError('GW_NOT_FOUND', 'Charge not found at gateway');
        if (ch.status !== 'captured') throw new AppError('GW_NOT_REFUNDABLE', 'Only captured charges can be refunded (status: ' + ch.status + ')');
        const left = ch.amount - (ch.refunded || 0);
        if (!Number.isInteger(amount) || amount <= 0 || amount > left) {
          throw new AppError('GW_BAD_AMOUNT', 'Refund amount must be between 1 and ' + left);
        }
        const refunded = (ch.refunded || 0) + amount;
        this.store.update('charges', chargeId, { refunded, status: refunded === ch.amount ? 'refunded' : 'captured' });
        this._move(ch.payerId, amount, 'refund', chargeId, reason || 'Refund');
        const rf = this.store.insert('gwRefunds', { id: TF.util.uid('rf'), chargeId, amount, reason: reason || '', at: this.now() });
        this._emit('refund.succeeded', this.store.get('charges', chargeId), { refundId: rf.id, refundAmount: amount });
        return { refundId: rf.id, status: 'succeeded', amount };
      });
      await this._delay();
      return res;
    }

    /** Run scheduled bank-side actions that are due (delayed capture / reversal). */
    tick() {
      const now = this.now();
      const due = this.store.filter('scheduled', (j) => !j.done && j.at <= now);
      if (!due.length) return 0;
      this.store.tx(() => {
        for (const job of due) {
          const ch = this.store.get('charges', job.chargeId);
          this.store.update('scheduled', job.id, { done: true });
          if (!ch || ch.status !== 'held') continue;
          if (job.action === 'capture') {
            this.store.update('charges', ch.id, { status: 'captured', settledAt: now });
            this._emit('charge.succeeded', this.store.get('charges', ch.id));
          } else {
            this.store.update('charges', ch.id, { status: 'reversed', reason: 'Bank reversed the unconfirmed debit', settledAt: now });
            this._move(ch.payerId, ch.amount, 'reversal', ch.id, 'Automatic reversal of failed transaction');
            this._emit('charge.reversed', this.store.get('charges', ch.id));
          }
        }
      });
      return due.length;
    }

    /** Hand over webhook events that are due. Each event is delivered once. */
    pullWebhooks() {
      this.store.refreshIfStale();
      const now = this.now();
      const due = this.store.filter('outbox', (e) => !e.delivered && e.deliverAt <= now);
      if (!due.length) return [];
      this.store.tx(() => due.forEach((e) => this.store.update('outbox', e.id, { delivered: true, deliveredAt: now })));
      return due.map((e) => ({ payload: e.payload, signature: e.signature }));
    }

    /** All charges for a payer (used by the "sandbox wallet" screen). */
    charges(payerId) {
      this.store.refreshIfStale();
      return this.store.filter('charges', (c) => !payerId || c.payerId === payerId);
    }
  }

  MockGateway.SCENARIOS = SCENARIOS;
  TF.MockGateway = MockGateway;
})();
