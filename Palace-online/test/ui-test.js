'use strict';
// Two real browsers play Palace through the page: create room, invite link, join, swap, play, results.
process.env.PALACE_FAST = '1';
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { server } = require('../server.js');

const OUT = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
let failures = 0;
const ok = (name, cond, extra) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : '  ' + (extra || ''))); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms) {
  const end = Date.now() + (ms || 8000);
  while (Date.now() < end) { try { if (await fn()) return true; } catch (e) { /* page changing */ } await sleep(40); }
  return false;
}

// click without being blocked by the sticky action bar on small screens
const tap = (loc) => loc.first().dispatchEvent('click');

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await chromium.launch();
  const errors = [];
  const mk = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 820 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|ERR_(TUNNEL|NAME|INTERNET|CONNECTION)|Failed to load resource/.test(m.text())) errors.push(name + ': ' + m.text()); });
    return page;
  };
  const A = await mk('host'), B = await mk('guest');

  /* ----- join screen ----- */
  await A.goto(base);
  ok('join screen shows', await A.locator('text=Play Palace with friends').isVisible());
  await A.screenshot({ path: path.join(OUT, '1-join.png') });
  await tap(A.locator('[data-act=create]'));
  ok('empty name is refused politely', await A.locator('.err').innerText().then((t) => /screen name/i.test(t)));
  await A.fill('#name', 'Alex');
  await tap(A.locator('[data-act=create]'));
  ok('host lands in a lobby with a room code', await until(async () => /^[A-Z]{4}$/.test((await A.locator('.code').innerText()).trim())));
  const code = (await A.locator('.code').innerText()).trim();
  const invite = await A.locator('#invite').inputValue();
  ok('invite link carries the room code', invite.endsWith('?room=' + code), invite);

  /* ----- friend joins from the invite link ----- */
  await B.goto(invite.replace(/^https?:\/\/[^/]+/, base.replace(/\/$/, '')));
  ok('invite page greets the friend and names the room', await B.locator('.panel h2').innerText().then((t) => /invited/i.test(t)) && await B.locator('[data-act=join]').innerText().then((t) => t.includes(code)));
  await B.fill('#name', 'Sam');
  await tap(B.locator('[data-act=join]'));
  ok('friend appears in the host lobby', await until(async () => (await A.locator('.plist li').count()) >= 3));
  const names = await A.locator('.plist .nm').allInnerTexts();
  ok('lobby lists both screen names and the computer', names.includes('Alex') && names.includes('Sam') && names.some((n) => /computer/.test(n)), names.join('|'));
  ok('friend sees waiting message, no host controls', await B.locator('.wait').innerText().then((t) => /Waiting for Alex/.test(t)) && (await B.locator('[data-act=start]').count()) === 0);
  await A.screenshot({ path: path.join(OUT, '2-lobby-host.png'), fullPage: true });
  await B.screenshot({ path: path.join(OUT, '3-lobby-guest.png') });

  /* host changes settings; the guest sees them */
  await tap(A.locator('input[name=diff][value=hard]'));
  await A.locator('#inv3').check();
  ok('guest sees the host settings', await until(async () => /Hard.*3s invisible/.test(await B.locator('.sumline').innerText())));

  /* ----- start, swap ----- */
  await tap(A.locator('[data-act=start]'));
  ok('both players reach the card swap', await until(async () => (await A.locator('[data-act=lock]').count()) && (await B.locator('[data-act=lock]').count())));
  for (let i = 0; i < 3; i++) await tap(A.locator('.hand button.card'));
  await A.screenshot({ path: path.join(OUT, '4-swap.png') });
  await tap(A.locator('[data-act=lock]'));
  ok('host waits while the friend is still choosing', await until(async () => /Waiting for Sam/.test(await A.locator('.status').innerText())));
  for (let i = 0; i < 3; i++) await tap(B.locator('.hand button.card'));
  await tap(B.locator('[data-act=lock]'));
  ok('play begins for both', await until(async () => (await A.locator('.need').count()) && (await B.locator('.need').count())));

  /* opponents' top cards are hidden */
  ok("a player never sees another player's top cards", await A.locator('.opp .card:not(.back):not(.empty)').count() === 0 && await B.locator('.opp .card:not(.back):not(.empty)').count() === 0);

  /* ----- play a full game ----- */
  let shotPlay = false, shotPile = false, turns = 0;
  const step = async (page) => {
    const over = await page.locator('.over').count();
    if (over) return 'over';
    const down = page.locator('.slots button.card.back[data-act=down]');
    if (await down.count()) { await tap(down); return 'move'; }
    if (!(await page.locator('.me.active').count())) return 'wait';
    if (await page.locator('[data-act=end]').count()) { await tap(page.locator('[data-act=end]')); return 'move'; }
    const forced = page.locator('.actions [data-act=pickup].primary');
    if (await forced.count()) { await tap(forced); return 'move'; }
    const cards = page.locator('button.card:not(.dim):not(.back)[data-act=card]');
    if (await cards.count()) {
      await tap(cards);
      const play = page.locator('[data-act=play]:not([disabled])');
      if (await play.count()) { await tap(play); return 'move'; }
    }
    return 'wait';
  };
  const t0 = Date.now();
  let result = null;
  while (Date.now() - t0 < 90000) {
    const ra = await step(A).catch(() => 'wait');
    const rb = await step(B).catch(() => 'wait');
    if (ra === 'move' || rb === 'move') turns++;
    if (!shotPlay && turns >= 6) {
      await A.screenshot({ path: path.join(OUT, '5-play.png') });
      shotPlay = true;
    }
    if (shotPlay && !shotPile && (await A.locator('[data-act=viewpile]').count())) {
      await tap(A.locator('[data-act=viewpile]'));
      await sleep(120);
      await A.screenshot({ path: path.join(OUT, '6-pile.png') });
      await tap(A.locator('[data-act=viewpile]'));
      shotPile = true;
    }
    if (ra === 'over' && rb === 'over') { result = 'over'; break; }
    await sleep(25);
  }
  ok('a full game finishes in the browsers', result === 'over', 'turns=' + turns);
  ok('both players see a results list', (await A.locator('.over li').count()) === 3 && (await B.locator('.over li').count()) === 3);
  await A.screenshot({ path: path.join(OUT, '7-over-host.png') });
  ok('only the host gets "Back to the lobby"', (await A.locator('[data-act=again]').count()) === 1 && (await B.locator('[data-act=again]').count()) === 0);
  await tap(A.locator('[data-act=again]'));
  ok('host returns everyone to the lobby', await until(async () => (await A.locator('.code').count()) && (await B.locator('.code').count())));

  /* ----- reload keeps the seat ----- */
  await B.reload();
  ok('a reload puts the friend straight back in the room', await until(async () => (await B.locator('.code').count()) && (await B.locator('.code').innerText()).trim() === code));

  /* ----- room that does not exist ----- */
  const C = await mk('stranger');
  await C.goto(base + '?room=QQQQ');
  await C.fill('#name', 'Zed');
  await tap(C.locator('[data-act=join]'));
  ok('a wrong room code shows a friendly error', await until(async () => /no room QQQQ/i.test(await C.locator('.err').innerText())));

  ok('no JavaScript errors in any browser', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' UI check(s) FAILED' : '\nall UI checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('UI test crashed:', e); process.exit(1); });
