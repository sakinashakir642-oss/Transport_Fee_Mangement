/* views-auth.js — login (3 roles) and student sign-up. */
(function () {
  'use strict';
  const TF = globalThis.TF;
  const UI = TF.ui;
  const esc = TF.util.esc;

  const ROLES = {
    student: { label: 'Student', idLabel: 'Roll number', placeholder: '24K-0001', autocomplete: 'username' },
    office: { label: 'Transport office', idLabel: 'Staff ID', placeholder: 'admin', autocomplete: 'username' },
    staff: { label: 'Bus staff', idLabel: 'Staff ID', placeholder: 'staff01', autocomplete: 'username' },
  };
  const DEMO = {
    student: [['24K-0001', 'Student@123', 'fee paid, has pass'], ['24K-0016', 'Student@123', 'route chosen, unpaid'], ['24K-0025', 'Student@123', 'new, no route yet']],
    office: [['admin', 'Admin@123', 'transport office']],
    staff: [['staff01', 'Staff@123', 'bus B-01 (R1)'], ['staff03', 'Staff@123', 'bus B-04 (R3)']],
  };

  UI.register('/login', {
    role: 'public', guestOnly: true, title: 'Log in',
    render(ctx) {
      const role = UI.state.loginRole || 'student';
      const r = ROLES[role];
      return '<div class="auth-grid">'
        + '<section class="auth-hero"><h1>Pay your transport fee online</h1>'
        + '<p>No more bank challans, queues or lost stamped copies.</p><ul>'
        + '<li>Choose your route and pickup stop</li><li>See your fee, due date and any late fee</li>'
        + '<li>Pay by card, mobile wallet or Raast QR (simulated)</li><li>Get an instant e-receipt and digital bus pass</li></ul>'
        + '<p class="small" style="color:#a9cfca">Transport office: manage routes, fees, verification, refunds and reports. Bus staff: check passes on the bus.</p></section>'
        + '<section class="auth-form"><h2>Log in</h2>'
        + '<div class="tabs" role="tablist">' + Object.keys(ROLES).map((k) => '<button type="button" role="tab" aria-selected="' + (k === role) + '" class="' + (k === role ? 'active' : '') + '" data-act="role" data-role="' + k + '">' + esc(ROLES[k].label) + '</button>').join('') + '</div>'
        + '<form data-form="login" autocomplete="on" novalidate><div class="form-error" role="alert"></div>'
        + '<div class="field"><label for="lid">' + esc(r.idLabel) + '</label><input id="lid" name="id" type="text" placeholder="' + esc(r.placeholder) + '" autocomplete="' + r.autocomplete + '" required></div>'
        + '<div class="field"><label for="lpw">Password</label><input id="lpw" name="password" type="password" autocomplete="current-password" required></div>'
        + '<button class="btn btn-block btn-lg" type="submit">Log in</button></form>'
        + (role === 'student' ? '<p class="mt small">New student? <a href="#/signup">Create an account with 25k-5612</a></p>' : '')
        + '<div class="demo-accounts"><strong>Demo accounts</strong> (click to fill):<br>'
        + DEMO[role].map((d) => '<button type="button" data-act="fill" data-id="' + d[0] + '" data-pw="' + d[1] + '">' + d[0] + '</button> <span class="muted">— ' + esc(d[2]) + '</span>').join('<br>')
        + '<br><span class="muted">Password: ' + esc(DEMO[role][0][1]) + '</span></div>'
        + '</section></div>';
    },
    mount(root) { const f = root.querySelector('#lid'); if (f) f.focus(); },
    actions: {
      role(el) { UI.state.loginRole = el.dataset.role; UI.render(); },
      fill(el) {
        document.getElementById('lid').value = el.dataset.id;
        document.getElementById('lpw').value = el.dataset.pw;
      },
    },
    forms: {
      login(data, form, ctx) {
        const role = UI.state.loginRole || 'student';
        if (!data.id.trim() || !data.password) throw new TF.AppError('VALIDATION', 'Enter your ' + ROLES[role].idLabel.toLowerCase() + ' and password.');
        const user = ctx.app.auth.login(role, data.id, data.password);
        const after = UI.state.afterLogin;
        UI.state.afterLogin = null;
        UI.login(user);
        if (after && after.startsWith(UI.homeFor(user.role).slice(0, 3))) UI.go(after);
        UI.toast('Welcome, ' + user.name + '.', 'ok');
      },
    },
  });

  UI.register('/signup', {
    role: 'public', guestOnly: true, title: 'Create account',
    render() {
      return '<div class="card" style="max-width:520px;width:100%"><h1>Create your student account</h1>'
        + '<p class="muted">Use your FAST roll number. You will use it to log in.</p>'
        + '<form data-form="signup" novalidate><div class="form-error" role="alert"></div>'
        + '<div class="row"><div class="field"><label for="sr">Roll number</label><input id="sr" name="rollNo" placeholder="24K-1234" required><div class="hint">Format: 24K-1234</div></div>'
        + '<div class="field"><label for="sp">Mobile (optional)</label><input id="sp" name="phone" type="tel" placeholder="03001234567"></div></div>'
        + '<div class="field"><label for="sn">Full name</label><input id="sn" name="name" autocomplete="name" required></div>'
        + '<div class="field"><label for="se">Email</label><input id="se" name="email" type="email" autocomplete="email" placeholder="k241234@nu.edu.pk" required></div>'
        + '<div class="row"><div class="field"><label for="sw">Password</label><input id="sw" name="password" type="password" autocomplete="new-password" required><div class="hint">At least 8 characters, with a letter and a digit.</div></div>'
        + '<div class="field"><label for="sc">Confirm password</label><input id="sc" name="confirm" type="password" autocomplete="new-password" required></div></div>'
        + '<button class="btn btn-block btn-lg" type="submit">Create account</button></form>'
        + '<p class="mt small">Already registered? <a href="#/login">Log in</a></p></div>';
    },
    forms: {
      signup(data, form, ctx) {
        const u = ctx.app.auth.register(data);
        const user = ctx.app.auth.login('student', u.loginId, data.password);
        UI.login(user);
        UI.toast('Account created. Next: choose your route.', 'ok');
        UI.go('/s/route');
      },
    },
  });
})();
