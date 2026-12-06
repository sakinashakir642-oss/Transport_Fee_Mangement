#!/usr/bin/env node
/*
 * Runs the same automated test suite as the browser page, from the command line:
 *     node tools/run-tests.js
 * Exit code 0 = all tests passed.
 */
'use strict';
const path = require('path');

const root = path.join(__dirname, '..');
const files = [
  'js/core/crypto.js', 'js/core/util.js', 'js/core/store.js', 'js/core/gateway.js',
  'js/core/services-auth.js', 'js/core/services-catalog.js', 'js/core/services-payments.js',
  'js/core/services-passes.js', 'js/core/services-reports.js', 'js/core/app.js', 'js/tests/test-suite.js',
];
files.forEach((f) => require(path.join(root, f)));

(async () => {
  console.log('Campus Transport Fee Payment System — automated tests\n');
  const results = await globalThis.TF.tests.runAll((r, i, n) => {
    const tag = r.pass ? 'PASS' : 'FAIL';
    console.log(`[${tag}] ${r.id}${r.scenario ? ' (scenario ' + r.scenario + ')' : ''} ${r.title}  — ${r.ms} ms`);
    console.log(`       ${r.actual}`);
  });
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} passed.`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
