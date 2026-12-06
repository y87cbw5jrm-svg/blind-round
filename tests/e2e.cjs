/* End-to-end test against a real local Supabase (supabase start) and the dev server (npm run dev).
   Three people in three browsers, each with a virtual passkey device:
   sign up with just a name (no email), create the passkey, sign out, sign back in with it,
   then run a whole meeting and check what the database holds at each step.

   Run:  npm run dev   (in one terminal)
         node tests/e2e.cjs
   Needs Playwright with Chromium (npm i -D playwright && npx playwright install chromium). */
const { chromium } = require('playwright');
const fs = require('fs');

const APP = process.env.APP_URL || 'http://localhost:5173';
const API = process.env.SUPABASE_URL || 'http://localhost:54321';
// The test reads the database directly to check what it holds, with the local stack's secret key.
// Taken from `supabase status` so no key is written in the repository.
const SECRET = process.env.SUPABASE_SECRET_KEY || (() => {
  const out = require('child_process').execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out.slice(out.indexOf('{'))).SECRET_KEY;
})();
const SHOTS = process.env.SHOTS || 'tests/shots';
const RUN = Date.now().toString(36);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
function ok(cond, label) {
  if (cond) console.log('ok   ' + label);
  else { failures++; console.log('FAIL ' + label); }
}

async function admin(path) {
  const r = await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: SECRET } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
}
async function authUser(id) {
  const r = await fetch(`${API}/auth/v1/admin/users/${id}`, { headers: { apikey: SECRET } });
  if (!r.ok) throw new Error(`auth user: ${r.status} ${await r.text()}`);
  return r.json();
}
async function until(fn, label, ms = 20000) {
  const t = Date.now();
  let last;
  while (Date.now() - t < ms) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(250);
  }
  throw new Error(`timed out: ${label} (last: ${JSON.stringify(last)})`);
}

async function person(browser, name, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { name, ctx, page, cdp, authenticatorId, errs };
}
const stage = P => P.page.locator('#stage').innerText();
const click = (P, sel) => P.page.click(sel);
async function signUp(P) {
  await P.page.waitForSelector('#nname');
  await P.page.fill('#nname', P.name);
  await click(P, '[data-act=acreate]');
  await P.page.waitForSelector('.offer [data-act=apkadd]');
}
async function createPasskey(P) {
  await click(P, '.offer [data-act=apkadd]');
  await P.page.waitForFunction(() => !document.querySelector('.offer'));
  const creds = await P.cdp.send('WebAuthn.getCredentials', { authenticatorId: P.authenticatorId });
  ok(creds.credentials.length === 1 && creds.credentials[0].isResidentCredential, `${P.name}: device holds one discoverable passkey`);
}
async function setRange(P, id, v) {
  await P.page.$eval('#' + id, (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
}
async function shot(P, file) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await P.page.screenshot({ path: `${SHOTS}/${file}.png`, fullPage: true });
}

(async () => {
  const browser = await chromium.launch();
  // Sign-ups are limited per network address; clear the local log so repeated runs don't hit it.
  if (/localhost|127\.0\.0\.1/.test(API)) await fetch(`${API}/rest/v1/account_creations?ip_hash=not.is.null`, { method: 'DELETE', headers: { apikey: SECRET } });
  const ana = await person(browser, 'Ana');
  const ben = await person(browser, 'Ben');
  const cai = await person(browser, 'Cai', { width: 390, height: 844 });

  /* ---- sign up with a name, then create the passkey ---- */
  for (const P of [ana, ben]) {
    await P.page.goto(APP);
    if (P === ana) {
      await P.page.waitForSelector('#nname');
      ok(!(await P.page.$('#aem')), 'sign-in asks for no email');
      await shot(P, '01-sign-in');
    }
    await signUp(P);
    if (P === ana) {
      await shot(P, '01-passkey-step');
      ok(!(await P.page.$('[data-act=lnew]')), 'Ana: nothing else until the passkey exists');
      await click(P, '.offer [data-act=aout]');
      await P.page.waitForSelector('.offer [data-act=aout]:has-text("Confirm")');
      ok(await P.page.$('.offer [data-act=apkadd]'), 'Ana: signing out first asks to confirm, and keeps her signed in');
    }
    await createPasskey(P);
    await P.page.waitForSelector('[data-act=lnew]');
    await P.page.waitForFunction(() => document.querySelectorAll('.pks .pk').length === 1);
    ok((await P.page.locator('#who').innerText()).includes(P.name), `${P.name}: signed in under the name given at sign-up`);
    ok((await P.page.locator('.acct').innerText()).includes('Signs in with passkeys only'), `${P.name}: account shows no email`);
    ok(!(await P.page.$('.pks [data-act=apkdel]')), `${P.name}: the only passkey can't be removed`);
  }
  {
    const uid = await ana.page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => /^sb-.*-auth-token$/.test(k)))).user.id);
    const u = await authUser(uid);
    ok(/^u-[0-9a-f-]{36}@passkey\.invalid$/.test(u.email) && !u.phone, 'Ana\'s account holds no real email or phone: ' + u.email.replace(/^u-.{8}/, 'u-…'));
  }
  await shot(ana, '02-account');

  /* ---- sign out, then back in with the passkey only ---- */
  for (const P of [ana, ben]) {
    await click(P, '[data-act=aout]');
    await P.page.waitForSelector('[data-act=apk]');
    await click(P, '[data-act=apk]');
    await P.page.waitForSelector('[data-act=lnew]');
    ok((await P.page.locator('#who').innerText()).includes(P.name), `${P.name}: signed back in with the passkey`);
  }
  await shot(ana, '03-lobby');

  /* ---- rename and keep the passkey ---- */
  await click(ana, '[data-act=apkedit]');
  await ana.page.fill('#apkname', 'Work laptop');
  await click(ana, '[data-act=apkren]');
  await ana.page.waitForFunction(() => document.querySelector('.pks').innerText.includes('Work laptop'));
  ok(true, 'Ana: passkey renamed');

  /* ---- Ana starts a meeting ---- */
  await ana.page.fill('#lnt', 'Q1 launch review');
  await ana.page.fill('#lnc', 'Whether to keep the March 31 date');
  await click(ana, '[data-act=lnew]');
  await ana.page.waitForSelector('#mlink');
  const link = await ana.page.inputValue('#mlink');
  const mid = new URL(link).searchParams.get('m');
  ok(/^[0-9a-f]{32}$/.test(mid), 'meeting link carries a 32-character random id');

  /* ---- Ben joins with the link; Cai opens it signed out, then signs up ---- */
  await ben.page.goto(link);
  await ben.page.waitForSelector('#q');
  await cai.page.goto(link);
  await cai.page.waitForSelector('.banner');
  ok((await stage(cai)).includes('invited'), 'Cai: invited banner before sign-in');
  await signUp(cai);
  await shot(cai, '03-passkey-step-mobile');
  await createPasskey(cai);
  await cai.page.waitForSelector('#q');
  ok(true, 'Cai: lands in the meeting after signing up');
  await until(async () => (await stage(ana)).includes('0 of 3 sealed'), 'Ana sees 3 people');

  /* ---- Ask ---- */
  const Q = {
    Ana: 'Will self-serve onboarding be live for all new customers by March 31?',
    Ben: 'Will support tickets per new account rise more than 20% in the first month?',
    Cai: 'Will the billing migration ship before April 1?',
  };
  for (const P of [ana, ben, cai]) {
    await P.page.fill('#q', Q[P.name]);
    await click(P, '[data-act=add]');
    await P.page.selectOption('#ty0', 'forecast');
    await click(P, '[data-act=lsealq]');
    await P.page.waitForFunction(() => document.querySelector('#stage').innerText.includes('Your questions · sealed'));
  }
  await shot(ana, '04-ask-sealed');
  await shot(cai, '04-ask-mobile');
  ok((await admin(`answers?meeting_id=eq.${mid}&select=id`)).length === 0, 'pool is empty before the host opens the questions');
  ok((await admin(`private_answers?meeting_id=eq.${mid}&select=user_id`)).length === 3, 'three sealed answers stored privately');
  const parts = await admin(`participants?meeting_id=eq.${mid}&select=sealed`);
  ok(parts.length === 3 && parts.every(p => p.sealed.q === true), 'room shows all three sealed');

  await until(async () => !(await ana.page.$('[data-act=lopen][data-k=q][disabled]')), 'open button enabled');
  await click(ana, '[data-act=lopen][data-k=q]');
  await until(async () => (await admin(`answers?meeting_id=eq.${mid}&kind=eq.q&select=id`)).length === 3, 'three questions arrive');
  const cols = Object.keys((await admin(`answers?meeting_id=eq.${mid}&limit=1`))[0]).sort().join(',');
  ok(cols === 'body,id,kind,meeting_id', 'pool rows hold no author or time: ' + cols);
  for (const P of [ana, ben, cai]) {
    await until(async () => (await stage(P)).includes('3 questions'), `${P.name} sees 3 questions`);
    const own = await P.page.locator('.pill.mine').count();
    ok(own === 1, `${P.name}: exactly one question marked as theirs (only on their screen)`);
  }
  await shot(ben, '05-sort');

  /* ---- Pick ---- */
  await click(ana, '[data-act=lstage][data-v="2"]');
  for (const P of [ana, ben, cai]) {
    await until(async () => (await stage(P)).includes('Which forecasts'), `${P.name} on the vote`);
    const plus = P.page.locator('[data-act=vp]');
    const which = { Ana: [0, 0, 0], Ben: [0, 0, 1], Cai: [0, 2, 2] }[P.name];
    for (const i of which) await plus.nth(i).click();
    await click(P, '[data-act=lsealv]');
    await P.page.waitForFunction(() => document.querySelector('#stage').innerText.includes('Your votes are sealed'));
  }
  await until(async () => !(await ana.page.$('[data-act=lopen][data-k=v][disabled]')), 'open votes enabled');
  await click(ana, '[data-act=lopen][data-k=v]');
  await until(async () => (await stage(ben)).includes('3 ballots counted'), 'ballots arrive');
  await click(ana, '[data-act=ldraw]');
  await until(async () => (await stage(cai)).includes('Random slot · drawn'), 'everyone sees the draw');
  await click(ana, '[data-act=lstart1]');

  /* ---- Estimate ---- */
  const E = { Ana: [70, 'Engineering is nearly done and the plan has slack.'], Ben: [40, 'Billing migration is a hard dependency.'], Cai: [55, 'Mobile QA has not started.'] };
  for (const P of [ana, ben, cai]) {
    await until(async () => (await P.page.$('#e1')), `${P.name} on round 1`);
    await setRange(P, 'e1', E[P.name][0]);
    await P.page.fill('#r1', E[P.name][1]);
    await click(P, '[data-act=lseal1]');
    await P.page.waitForFunction(() => document.querySelector('#stage').innerText.includes('Your estimate · sealed'));
  }
  ok((await admin(`answers?meeting_id=eq.${mid}&kind=eq.r1&select=id`)).length === 0, 'no estimate is shared before round 1 opens');
  await until(async () => !(await ana.page.$('[data-act=lopen][data-k=r1][disabled]')), 'open estimates enabled');
  await click(ana, '[data-act=lopen][data-k=r1]');
  for (const P of [ana, ben, cai]) await until(async () => (await stage(P)).includes('Estimates run from 40% to 70%'), `${P.name} sees the spread`);
  ok((await stage(ben)).includes('Median 55%'), 'median 55%');
  await shot(ana, '06-reveal');
  await shot(cai, '06-reveal-mobile');

  /* ---- Talk, re-estimate ---- */
  await click(ana, '[data-act=lstage][data-v="5"]');
  await until(async () => (await stage(ben)).includes('Talk about the gap'), 'talk step');
  await click(ana, '[data-act=ltgo]');
  await until(async () => (await stage(cai)).includes('timer is running'), 'timer shared');
  await click(ana, '[data-act=lstage][data-v="6"]');
  const E2 = { Ana: 60, Ben: 45, Cai: 50 };
  for (const P of [ana, ben, cai]) {
    await until(async () => (await P.page.$('#e2')), `${P.name} on round 2`);
    await setRange(P, 'e2', E2[P.name]);
    await P.page.check('input[name=mv][value=none]');
    await click(P, '[data-act=lseal2]');
    await P.page.waitForFunction(() => document.querySelector('#stage').innerText.includes('Your round 2 · sealed'));
  }
  await until(async () => !(await ana.page.$('[data-act=lopen][data-k=r2][disabled]')), 'open round 2 enabled');
  await click(ana, '[data-act=lopen][data-k=r2]');
  await until(async () => (await stage(ben)).includes('Group answer: 50%, down from 55%'), 'group answer');
  await shot(ben, '07-round2');

  /* ---- Score ---- */
  await click(ana, '[data-act=lstage][data-v="7"]');
  await until(async () => (await ana.page.$('[data-act=lout][data-v="1"]')), 'score step');
  await click(ana, '[data-act=lout][data-v="1"]');
  const res = await until(async () => { const r = await admin(`results?meeting_id=eq.${mid}`); return r.length ? r[0] : null; }, 'result recorded');
  ok(res.outcome === 1 && Number(res.r1) === 55 && Number(res.r2) === 50 && res.n === 3, 'team record: r1 55, r2 50, yes, 3 people ' + JSON.stringify([res.r1, res.r2, res.outcome, res.n]));
  await until(async () => (await stage(cai)).includes('forecasts where round 2 beat round 1'), 'Cai sees the team record');
  ok((await stage(cai)).includes('0 of 1'), 'round 2 moved away from the outcome, and the record says so');
  await shot(ana, '08-score');

  /* ---- Lobby lists, ending ---- */
  await click(ben, '[data-act=lobby]');
  await until(async () => (await stage(ben)).includes('Q1 launch review'), 'Ben sees the meeting in his list');
  ok((await stage(ben)).includes('Hosted by Ana'), 'Ben sees who hosts it');
  await click(ana, '[data-act=lobby]');
  await ana.page.waitForSelector('[data-act=lend]');
  await click(ana, '[data-act=lend]');
  await click(ana, '[data-act=lend]');
  await until(async () => (await admin(`meetings?id=eq.${mid}&select=ended_at`))[0].ended_at, 'meeting ended');
  ok((await admin(`answers?meeting_id=eq.${mid}&select=id`)).length === 0, 'ending deletes the shared answers');
  ok((await admin(`private_answers?meeting_id=eq.${mid}&select=user_id`)).length === 0, 'ending deletes everyone’s sealed answers');
  ok((await admin(`results?meeting_id=eq.${mid}&select=meeting_id`)).length === 1, 'the team record stays');
  await until(async () => (await stage(cai)).includes('isn’t running'), 'Cai sees that it ended', 25000);
  await until(async () => !(await stage(ben)).includes('Q1 launch review'), 'meeting leaves Ben’s list', 25000);

  for (const P of [ana, ben, cai]) ok(P.errs.length === 0, `${P.name}: no page errors ${P.errs.length ? JSON.stringify(P.errs) : ''}`);
  await browser.close();
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
