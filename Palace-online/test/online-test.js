'use strict';
// End-to-end test of the Palace server over real WebSockets.
process.env.PALACE_FAST = '1';
const WebSocket = require('ws');
const crypto = require('crypto');
const { server, rooms } = require('../server.js');

let failures = 0;
function ok(name, cond, extra) {
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : '  ' + (extra || '')));
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newPid = () => crypto.randomBytes(12).toString('hex');

class Client {
  constructor(port, name) {
    this.port = port; this.name = name; this.pid = newPid();
    this.state = null; this.errors = []; this.raw = []; this.closed = false;
  }
  connect() {
    return new Promise((resolve) => {
      this.ws = new WebSocket('ws://127.0.0.1:' + this.port + '/ws');
      this.ws.on('open', resolve);
      this.ws.on('message', (d) => {
        const text = d.toString();
        this.raw.push(text);
        const m = JSON.parse(text);
        if (m.t === 'state') this.state = m;
        else if (m.t === 'error') this.errors.push(m);
      });
      this.ws.on('close', () => { this.closed = true; });
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  join(code) { this.send({ t: 'join', pid: this.pid, name: this.name, code: code }); }
  async until(fn, ms) {
    const end = Date.now() + (ms || 4000);
    while (Date.now() < end) { if (fn(this.state)) return true; await sleep(10); }
    return false;
  }
  // One move, chosen the way a simple player would. Returns true if a move was sent.
  move() {
    const s = this.state;
    if (!s || s.phase !== 'play' || s.cur !== s.you) return false;
    if (s.zone === 'down') { this.send({ t: 'down', idx: 0 }); return true; }
    const cards = s.zone === 'hand' ? s.mine.hand : s.mine.up;
    if (s.bonus !== null) {
      const same = cards.filter((c) => c.r === s.bonus).map((c) => c.id);
      this.send({ t: 'play', ids: same }); return true;
    }
    if (!s.legal || !s.legal.length) { this.send({ t: 'pickup' }); return true; }
    const r = Math.min.apply(null, s.legal);
    this.send({ t: 'play', ids: cards.filter((c) => c.r === r).map((c) => c.id) });
    return true;
  }
}

async function playOut(clients, ms) {
  const end = Date.now() + (ms || 20000);
  while (Date.now() < end) {
    const s = clients.find((c) => c.state) && clients.find((c) => c.state).state;
    if (s && s.phase === 'over') return true;
    clients.forEach((c) => { if (!c.closed) c.move(); });
    await sleep(15);
  }
  return false;
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  /* ----- room, names, lobby ----- */
  const a = new Client(port, 'Alex'); await a.connect(); a.join(null);
  ok('host gets a state after creating a room', await a.until((s) => s && s.code));
  const code = a.state.code;
  ok('room code is 4 letters', /^[A-Z]{4}$/.test(code), code);
  ok('creator is host, in the lobby', a.state.phase === 'lobby' && a.state.youHost);

  const b = new Client(port, 'Alex'); await b.connect(); b.join(code.toLowerCase());
  ok('second player joins (code is case-insensitive)', await b.until((s) => s && s.lobby && s.lobby.length === 2));
  ok('duplicate screen name is made unique', b.state.lobby[1].name === 'Alex 2', JSON.stringify(b.state.lobby));
  ok('joiner is not host', !b.state.youHost);

  const bad = new Client(port, 'Zed'); await bad.connect(); bad.join('QQQQ');
  await sleep(100);
  ok('unknown room code gives a clear error', bad.errors.some((e) => e.code === 'room_not_found'));

  b.send({ t: 'settings', bots: 0, difficulty: 'hard' }); await sleep(60);
  ok('non-host cannot change settings', a.state.settings.difficulty === 'normal');
  b.send({ t: 'start' }); await sleep(60);
  ok('non-host cannot start the game', a.state.phase === 'lobby');

  a.send({ t: 'settings', bots: 5, difficulty: 'hard', inv3: true, seven: true });
  await a.until((s) => s.settings.difficulty === 'hard');
  ok('host settings apply, computers capped to free seats', a.state.settings.bots === 2 && a.state.settings.inv3 && a.state.settings.seven, JSON.stringify(a.state.settings));
  a.send({ t: 'settings', bots: 1 });
  await a.until((s) => s.settings.bots === 1);

  /* ----- start, swap, hidden information ----- */
  a.send({ t: 'start' });
  ok('game starts in the swap phase for everyone', await a.until((s) => s.phase === 'swap') && await b.until((s) => s.phase === 'swap'));
  ok('3 human + computer seats', a.state.seats.length === 3 && a.state.seats.filter((x) => x.bot).length === 1);
  ok('each player has 6 cards in hand and 3 face down', a.state.mine.hand.length === 6 && a.state.mine.down === 3);

  const aIds = new Set([...a.state.mine.hand, ...a.state.mine.up].map((c) => c.id));
  const bIds = [...b.state.mine.hand].map((c) => c.id);
  const aSawBCards = a.raw.some((t) => bIds.some((id) => new RegExp('"id":' + id + '[,}]').test(t)));
  ok("one player's messages never contain another player's cards", !aSawBCards);
  ok('opponents are shown only as counts', a.state.seats.every((x) => typeof x.hand === 'number' && typeof x.up === 'number'));

  a.send({ t: 'swap', ids: a.state.mine.hand.slice(0, 2).map((c) => c.id) }); await sleep(60);
  ok('swapping the wrong number of cards is refused', a.errors.some((e) => e.code === 'illegal') && a.state.mine.up.length === 0);
  a.send({ t: 'swap', ids: b.state.mine.hand.slice(0, 3).map((c) => c.id) }); await sleep(60);
  ok("swapping someone else's cards is refused", a.state.mine.up.length === 0);

  a.send({ t: 'swap', ids: a.state.mine.hand.slice(0, 3).map((c) => c.id) });
  await sleep(80);
  ok('game waits while one human has not laid their cards', a.state.phase === 'swap' && a.state.mine.up.length === 3);
  b.send({ t: 'swap', ids: b.state.mine.hand.slice(0, 3).map((c) => c.id) });
  ok('play starts once everyone has laid their top cards', await a.until((s) => s.phase === 'play'));

  /* ----- illegal moves and wrong-turn moves ----- */
  const waiting = [a, b].find((c) => c.state.cur !== c.state.you);
  const before = JSON.stringify(waiting.state.mine);
  waiting.send({ t: 'play', ids: waiting.state.mine.hand.slice(0, 1).map((c) => c.id) }); await sleep(60);
  ok('playing out of turn does nothing', JSON.stringify(waiting.state.mine) === before);

  /* ----- reconnect mid-game ----- */
  await sleep(150);
  const handBefore = JSON.stringify(b.state.mine.hand);
  const seatBefore = b.state.you;
  b.ws.close(); await sleep(100);
  const b2 = new Client(port, 'Alex'); b2.pid = b.pid; await b2.connect(); b2.join(code);
  ok('same player rejoins their seat after a drop', await b2.until((s) => s && s.phase !== 'lobby' && s.you === seatBefore));
  ok('away flag clears on return', b2.state.seats[seatBefore].away === false);

  /* ----- name takeover (closed tab, new browser) ----- */
  b2.ws.close(); await sleep(60);
  ok("the others see the dropped player as away", await a.until((s) => s.seats.some((x) => x.away)));
  const stranger = new Client(port, 'Mallory'); await stranger.connect(); stranger.join(code);
  await sleep(100);
  ok('a stranger cannot join a game in progress', stranger.errors.some((e) => e.code === 'in_progress'));
  const b3 = new Client(port, 'alex 2'); await b3.connect(); b3.join(code);
  ok('rejoining with the same name takes the seat back', await b3.until((s) => s && s.phase !== 'lobby' && s.you === seatBefore));

  /* ----- play to the end ----- */
  a.errors.length = 0; b3.errors.length = 0;   // the bad swaps above were deliberate
  ok('a full game finishes', await playOut([a, b3], 25000));
  const s = a.state;
  ok('everyone is placed, one loser', s.finished.length === 3 && Number.isInteger(s.loser), JSON.stringify(s.finished));
  ok('no unexpected errors during play', [a, b3].every((c) => c.errors.filter((e) => e.code === 'illegal').length === 0),
    JSON.stringify(a.errors.concat(b3.errors)));

  /* ----- play again ----- */
  b3.send({ t: 'lobby' }); await sleep(60);
  ok('only the host can return to the lobby', a.state.phase === 'over');
  a.send({ t: 'lobby' });
  ok('host sends everyone back to the lobby', await a.until((s) => s.phase === 'lobby') && await b3.until((s) => s.phase === 'lobby'));

  /* ----- a player who vanishes: the computer covers their turns ----- */
  a.send({ t: 'settings', bots: 1, difficulty: 'casual', inv3: false, seven: false });
  await a.until((s) => s.settings.difficulty === 'casual');
  a.send({ t: 'start' });
  await a.until((s) => s.phase === 'swap');
  a.send({ t: 'swap', ids: a.state.mine.hand.slice(0, 3).map((c) => c.id) });
  b3.ws.close();                                       // second human leaves during the swap
  ok('play begins even if someone drops while choosing cards', await a.until((s) => s.phase === 'play'));
  ok('a dropped player and a computer cannot stall the table', await playOut([a], 25000));

  /* ----- lone player and empty-room cleanup ----- */
  const solo = new Client(port, 'Solo'); await solo.connect(); solo.join(null);
  await solo.until((s) => s && s.code);
  solo.send({ t: 'settings', bots: 0 }); await sleep(50);
  solo.send({ t: 'start' }); await sleep(80);
  ok('cannot start with only one player', solo.state.phase === 'lobby' && solo.errors.some((e) => e.code === 'need_players'));
  const soloCode = solo.state.code;
  solo.ws.close(); await sleep(100);
  ok('an empty lobby is removed at once', !rooms.has(soloCode));

  a.ws.close(); await sleep(2200);
  ok('an abandoned game room is cleaned up after the idle time', !rooms.has(code), [...rooms.keys()].join());

  /* ----- hostile input ----- */
  const evil = new Client(port, '<img src=x onerror=alert(1)>\u202Ebob\u200b'); await evil.connect(); evil.join(null);
  await evil.until((s) => s && s.code);
  const shown = evil.state.lobby[0].name;
  ok('screen names are cleaned of tags and invisible characters', !/[<>\u202e\u200b]/.test(shown) && shown.length <= 16, JSON.stringify(shown));
  evil.ws.send('not json at all'); evil.ws.send(JSON.stringify({ t: 'play', ids: ['x', {}] })); evil.ws.send(JSON.stringify({ t: 'nope' }));
  await sleep(80);
  ok('garbage messages are ignored without crashing the server', !evil.closed);
  evil.ws.close();

  server.close();
  console.log(failures ? '\n' + failures + ' check(s) FAILED' : '\nall online checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('test crashed:', e); process.exit(1); });
