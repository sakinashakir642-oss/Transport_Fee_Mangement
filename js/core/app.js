/*
 * app.js — wires the store, clock, mock gateway and services together, and
 * provides demo seed data.
 *
 *   const app = TF.createApp();                       // browser, persisted in localStorage
 *   const app = TF.createApp({ persist: false, ... }); // in-memory (tests / load test)
 */
(function () {
  'use strict';
  const TF = (globalThis.TF = globalThis.TF || {});
  const U = TF.util;
  const { AppError } = U;

  const DEFAULT_CONFIG = {
    QUOTE_TTL_MS: 15 * 60000,          // fee quote is locked for 15 minutes
    NOT_FOUND_GRACE_MS: 60000,         // gateway "no record" is trusted only after 60 s
    RECONCILE_EVERY_MS: 15000,         // pending payments are re-checked every 15 s
    GATEWAY_CONFIRM_DELAY_MS: 20000,   // sandbox bank settles a timed-out debit after 20 s
    LOGIN_MAX_FAILURES: 5,
    LOGIN_WINDOW_MS: 15 * 60000,
    LOGIN_LOCK_MS: 15 * 60000,
    HASH_ITERATIONS: 1000,
    AUDIT_MAX: 3000,
  };

  TF.createApp = function (opts) {
    opts = opts || {};
    const persist = opts.persist !== false;
    const adapter = opts.adapter || (persist ? new TF.LocalStorageAdapter() : null);
    const config = Object.assign({}, DEFAULT_CONFIG, opts.config || {});
    const prefix = opts.keyPrefix || 'tfps';

    const app = { config, currentUser: null, _nowOverride: null };
    app.clock = opts.clock || new TF.SimClock(persist ? adapter : null, prefix + '.clockOffset');
    app.now = () => (app._nowOverride != null ? app._nowOverride : app.clock.now());
    app.db = new TF.Store({ adapter, key: prefix + '.db.v1', persist });
    app.gatewayStore = new TF.Store({ adapter, key: prefix + '.gateway.v1', persist });
    app.gateway = new TF.MockGateway({
      store: app.gatewayStore, now: app.now, confirmDelayMs: config.GATEWAY_CONFIRM_DELAY_MS,
      latency: opts.gatewayLatency || (() => 350 + Math.floor(Math.random() * 450)),
    });

    app.actorLabel = () => (app.currentUser ? app.currentUser.loginId : 'system');
    app.audit = (action, details, actor) => {
      const coll = app.db.coll('audit');
      app.db.insert('audit', {
        id: U.uid('aud'), at: app.now(), action,
        actor: actor ? actor.label : app.actorLabel(),
        actorId: actor ? actor.id : (app.currentUser ? app.currentUser.id : null),
        details: details || {},
      });
      if (coll.length > config.AUDIT_MAX) coll.splice(0, coll.length - config.AUDIT_MAX);
    };
    app.auditTx = (action, details, actor) => app.db.tx(() => app.audit(action, details, actor));
    app.requireRole = (...roles) => {
      if (!app.currentUser || !roles.includes(app.currentUser.role)) {
        throw new AppError('FORBIDDEN', 'You do not have permission to do this.');
      }
    };

    app.auth = TF.services.auth(app);
    app.catalog = TF.services.catalog(app);
    app.payments = TF.services.payments(app);
    app.passes = TF.services.passes(app);
    app.changes = TF.services.changes(app);
    app.reports = TF.services.reports(app);

    /** Pick up writes made by other tabs. */
    app.sync = () => {
      if (app.clock.reload) app.clock.reload();
      const a = app.db.refreshIfStale();
      const b = app.gatewayStore.refreshIfStale();
      return a || b;
    };

    /**
     * Background work, run every few seconds by the UI (and manually by tests):
     * bank-side scheduled settlements, webhook delivery, reconciliation.
     */
    let ticking = false;
    app.tick = async () => {
      if (ticking || app.db.isEmpty()) return { skipped: true };
      ticking = true;
      try {
        app.sync();
        app.gateway.tick();
        const events = app.gateway.pullWebhooks();
        for (const e of events) await app.payments.handleWebhook(e);
        const rec = await app.payments.reconcileStale();
        return { events: events.length, reconciled: rec.checked, changed: rec.changed };
      } finally {
        ticking = false;
      }
    };

    /** Office: full backup of the system and the sandbox gateway as JSON text. */
    app.exportBackup = () => {
      app.requireRole('office');
      app.sync();
      app.auditTx('BACKUP_DOWNLOADED', {});
      return JSON.stringify({
        format: 'tfps-backup', version: 1, createdAt: app.now(), createdBy: app.actorLabel(),
        db: app.db.data, gateway: app.gatewayStore.data,
      });
    };

    /** Office: restore a backup made by exportBackup(). Validates before changing anything. */
    app.importBackup = (text) => {
      app.requireRole('office');
      let o;
      try { o = JSON.parse(text); } catch (e) { throw new AppError('BAD_BACKUP', 'This file is not valid JSON.'); }
      if (!o || o.format !== 'tfps-backup' || o.version !== 1) throw new AppError('BAD_BACKUP', 'This is not a Transport Fee System backup file.');
      const d = o.db || {};
      const ok = d.meta && d.meta.settings && d.meta.passSecret && Array.isArray(d.users) && Array.isArray(d.routes)
        && d.users.some((u) => u.role === 'office') && o.gateway && o.gateway.meta;
      if (!ok) throw new AppError('BAD_BACKUP', 'The backup file is incomplete or damaged; nothing was changed.');
      const actor = app.currentUser ? { id: app.currentUser.id, label: app.currentUser.loginId } : null;
      app.db.replaceAll(d);
      app.gatewayStore.replaceAll(o.gateway);
      app.auditTx('BACKUP_RESTORED', { backupFrom: o.createdAt, by: actor ? actor.label : 'system' }, actor);
      return { createdAt: o.createdAt, users: d.users.length, payments: (d.payments || []).length };
    };

    app.isSeeded = () => !app.db.isEmpty();
    app.seed = (o) => seed(app, o || {});
    app.resetAll = () => {
      app.db.wipe();
      app.gatewayStore.wipe();
      if (app.clock.reset) app.clock.reset();
      app.currentUser = null;
    };
    return app;
  };

  /* ================================ seed data ================================ */

  const ROUTES = [
    { code: 'R1', name: 'Gulshan-e-Iqbal', fee: 32000, desc: 'Via University Road and Safoora', stops: [['NIPA Chowrangi', '06:40'], ['Gulshan Chowrangi', '06:48'], ['Johar Mor', '06:58'], ['Safoora Chowrangi', '07:12']] },
    { code: 'R2', name: 'North Nazimabad', fee: 36000, desc: 'Via Nagan Chowrangi and Sohrab Goth', stops: [['Hyderi Market', '06:30'], ['Five Star Chowrangi', '06:38'], ['Nagan Chowrangi', '06:50'], ['Sohrab Goth', '07:05']] },
    { code: 'R3', name: 'Clifton / DHA', fee: 40000, desc: 'Via Korangi Road and Quaidabad', stops: [['Teen Talwar', '06:15'], ['Khayaban-e-Ittehad', '06:28'], ['Qayyumabad', '06:48'], ['Quaidabad', '07:05']] },
    { code: 'R4', name: 'Saddar / PECHS', fee: 34000, desc: 'Via Shahrah-e-Faisal', stops: [['Regal Chowk', '06:30'], ['Nursery', '06:42'], ['Tariq Road', '06:50'], ['Drigh Road', '07:02']] },
    { code: 'R5', name: 'Malir / Landhi', fee: 26000, desc: 'Via Malir Halt', stops: [['Landhi No. 6', '06:40'], ['Model Colony', '06:48'], ['Malir Halt', '06:55'], ['Malir Cantt Gate', '07:05']] },
  ];
  const BUSES = [['B-01', 'R1', 'Abdul Ghaffar'], ['B-02', 'R1', 'Muhammad Rafiq'], ['B-03', 'R2', 'Sher Khan'], ['B-04', 'R3', 'Nadeem Abbas'], ['B-05', 'R4', 'Imran Ali'], ['B-06', 'R5', 'Gul Muhammad']];
  const NAMES = ['Ayesha Siddiqui', 'Hamza Qureshi', 'Fatima Zahra', 'Ali Raza', 'Zainab Khan', 'Usman Tariq', 'Maryam Javed', 'Bilal Ahmed', 'Hira Shah', 'Saad Malik',
    'Iqra Hussain', 'Taha Farooq', 'Anam Baig', 'Fahad Sheikh', 'Sana Iqbal', 'Hassan Mirza', 'Mahnoor Ali', 'Owais Khan', 'Rida Naveed', 'Shayan Akhtar',
    'Laiba Kamran', 'Abdullah Noor', 'Areeba Asif', 'Daniyal Hameed', 'Kinza Rauf', 'Moiz Haider', 'Eman Zafar', 'Rayyan Saleem', 'Aleena Yousuf', 'Huzaifa Aslam'];

  function seasonName(ymd) {
    const m = Number(ymd.slice(5, 7));
    const y = ymd.slice(0, 4);
    if (m <= 5) return ['Spring', y];
    if (m <= 7) return ['Summer', y];
    return ['Fall', y];
  }

  async function seed(app, o) {
    const db = app.db;
    if (!db.isEmpty()) throw new AppError('ALREADY_SEEDED', 'Data already exists.');
    const now = app.now();
    const today = U.toYMD(now);
    const startDate = o.startDate || U.addDaysYMD(today, -30);
    const endDate = o.endDate || U.addDaysYMD(startDate, 140);
    const dueDate = o.dueDate || U.addDaysYMD(today, 10);
    const [season, year] = seasonName(startDate);
    const nStudents = o.students == null ? 30 : o.students;
    const demo = o.demo !== false;

    app.gateway.init(TF.crypto.randomHex(24));
    db.tx(() => {
      db.setMeta({
        version: 1, createdAt: now, passSecret: TF.crypto.randomHex(32),
        settings: {
          semesterCode: (season + '-' + year).toUpperCase(), semesterName: season + ' ' + year,
          startDate, endDate, dueDate,
          lateFee: o.lateFee || { type: 'per_day', amount: 100, cap: 3000, graceDays: 0 },
        },
      });
      const routeIds = {};
      for (const r of ROUTES) {
        const rec = db.insert('routes', {
          id: U.uid('rt'), code: r.code, name: r.name, description: r.desc, fee: r.fee, feeVersion: 1, active: true,
          stops: r.stops.map(([name, pickupTime]) => ({ id: U.uid('stp'), name, pickupTime })), createdAt: now, updatedAt: now,
        });
        routeIds[r.code] = rec.id;
      }
      const busIds = {};
      for (const [number, code, driver] of BUSES) busIds[number] = db.insert('buses', { id: U.uid('bus'), number, routeId: routeIds[code], capacity: 50, driver }).id;
      app.auth.createUser({ role: 'office', loginId: 'admin', name: 'Transport Office (Admin)', email: 'transport.office@example.edu', password: 'Admin@123' });
      app.auth.createUser({ role: 'staff', loginId: 'staff01', name: 'Kashif Mehmood', busId: busIds['B-01'], password: 'Staff@123' });
      app.auth.createUser({ role: 'staff', loginId: 'staff02', name: 'Rashid Hussain', busId: busIds['B-03'], password: 'Staff@123' });
      app.auth.createUser({ role: 'staff', loginId: 'staff03', name: 'Waqar Ahmed', busId: busIds['B-04'], password: 'Staff@123' });
      for (let i = 1; i <= nStudents; i++) {
        const roll = '24K-' + U.pad(i, 4);
        app.auth.createUser({
          role: 'student', loginId: roll, rollNo: roll, name: NAMES[(i - 1) % NAMES.length] + (i > NAMES.length ? ' ' + Math.ceil(i / NAMES.length) : ''),
          email: 'k24' + U.pad(i, 4) + '@example.edu', phone: '0300' + U.pad(1000000 + i, 7), password: 'Student@123',
        });
      }
      app.audit('SYSTEM_SEEDED', { students: nStudents, demo }, { id: null, label: 'system' });
    });
    if (demo) await seedDemoActivity(app, now);
    return true;
  }

  /** Realistic activity: payments spread over past days, a route change, violations. */
  async function seedDemoActivity(app, now) {
    const db = app.db;
    const savedLatency = app.gateway.latency;
    app.gateway.latency = () => 0;
    const students = app.auth.students().sort((a, b) => a.rollNo.localeCompare(b.rollNo));
    const routes = app.catalog.routes();
    const methods = [
      ['card', { cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvc: '123', holder: 'Demo Student' }],
      ['wallet', { phone: '03001234567', otp: '123456' }],
      ['raast', { approved: true, raastId: 'demo@raast' }],
    ];
    try {
      for (let i = 0; i < students.length; i++) {
        const st = students[i];
        if (i >= 22) continue; // last ones: registered, no route yet
        const r = routes[i % routes.length];
        app._nowOverride = now - (28 - i) * U.DAY_MS - 3 * 3600000;
        app.catalog.selectRoute(st.id, r.id, r.stops[i % r.stops.length].id);
        if (i < 14) {
          const inv = app.catalog.getQuote(st.id);
          const [m, d] = methods[i % 3];
          await app.payments.pay({ studentId: st.id, invoiceId: inv.id, method: m, details: d, scenario: 'success' });
        }
      }
      // A completed route change to a dearer route (student 2, R2 → R3): old pass revoked.
      if (students.length > 3) {
        app._nowOverride = now - 6 * U.DAY_MS;
        const s2 = students[1];
        const enr = app.catalog.enrollment(s2.id);
        const to = routes.filter((r) => r.fee > app.catalog.route(enr.routeId).fee).sort((a, b) => b.fee - a.fee)[0];
        if (to) {
          const res = app.changes.request(s2.id, to.id, to.stops[0].id);
          if (res.invoice) await app.payments.pay({ studentId: s2.id, invoiceId: res.invoice.id, method: 'wallet', details: methods[1][1], scenario: 'success' });
        }
      }
      // A route change to a cheaper route (student 7): refund request waiting for the office.
      if (students.length > 7) {
        app._nowOverride = now - 2 * U.DAY_MS;
        const s7 = students[6];
        const enr = app.catalog.enrollment(s7.id);
        const cheaper = routes.filter((r) => r.fee < app.catalog.route(enr.routeId).fee).sort((a, b) => a.fee - b.fee)[0];
        if (cheaper) app.changes.request(s7.id, cheaper.id, cheaper.stops[1].id);
      }
      // Violations reported by bus staff.
      const staff = app.auth.staffUsers()[0];
      if (staff && students.length > 16) {
        app.currentUser = staff;
        app._nowOverride = now - 3 * U.DAY_MS;
        const bus = app.catalog.bus(staff.busId);
        app.passes.reportViolation({ busId: bus.id, rollNo: students[15].rollNo, reason: 'NO_PASS', notes: 'Said fee will be paid this week.' });
        app._nowOverride = now - 1 * U.DAY_MS;
        app.passes.reportViolation({ busId: bus.id, rollNo: '', description: 'Male student, blue jacket, boarded at Johar Mor', reason: 'WRONG_ROUTE', notes: 'Showed a pass for R3.' });
      }
    } finally {
      app._nowOverride = null;
      app.currentUser = null;
      app.gateway.latency = savedLatency;
    }
    // Deliver the webhooks generated while seeding (they are ignored idempotently).
    const events = app.gateway.pullWebhooks();
    for (const e of events) await app.payments.handleWebhook(e);
  }

  TF.DEFAULT_CONFIG = DEFAULT_CONFIG;
})();
