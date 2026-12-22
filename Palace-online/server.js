'use strict';
/* Palace game server.
   - Serves the game page and a WebSocket at /ws.
   - Keeps every room's game on the server and uses engine.js as the referee.
   - Each player only ever receives their own cards. Opponents' hands and top cards stay hidden. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const E = require('./engine.js');

const PORT = Number(process.env.PORT) || 3000;
const FAST = process.env.PALACE_FAST === '1';           // tests only: shortens every timer
const BOT_DELAY = FAST ? 5 : 1100;                      // computer "thinking" time
const TAKEOVER_MS = FAST ? 150 : 12000;                 // a dropped player's turn is played for them after this
const ROOM_IDLE_MS = FAST ? 1500 : 10 * 60 * 1000;      // an empty room is deleted after this
const SWEEP_MS = FAST ? 200 : 30 * 1000;
const MAX_ROOMS = 300;
const MAX_SEATS = 4;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const BOT_NAMES = ['Mia', 'Theo', 'Ravi', 'June', 'Sol', 'Kai'];
const DIFFS = ['casual', 'normal', 'hard'];

const INDEX_HTML = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

const rooms = new Map();

/* ---------------- helpers ---------------- */

function send(ws, obj) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* socket closing */ }
  }
}

function fail(ws, code, msg) { send(ws, { t: 'error', code: code, msg: msg }); }

function cleanName(raw) {
  var s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb<>]/g, '')
    .replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, 16).join('').trim();
  return s || 'Player';
}

function uniqueName(room, base) {
  var taken = new Set(room.players.map(function (p) { return p.name.toLowerCase(); }));
  if (!taken.has(base.toLowerCase())) return base;
  for (var i = 2; i < 10; i++) {
    var cand = Array.from(base).slice(0, 13).join('') + ' ' + i;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return Array.from(base).slice(0, 10).join('') + ' ' + (100 + Math.floor(Math.random() * 900));
}

function makeCode() {
  for (var tries = 0; tries < 200; tries++) {
    var c = '';
    for (var i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}

function newPlayer(pid, name) {
  return { pid: pid, name: name, ws: null, goneAt: null, left: false };
}

function seatOf(room, player) {
  for (var i = 0; i < room.seats.length; i++) if (room.seats[i].player === player) return i;
  return -1;
}

function shuffle(a) {
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* ---------------- what each player is allowed to see ---------------- */

function needOf(g) {
  var t = E.effTop(g);
  if (!t || t.r === 2) return 'any';
  if (g.rules.seven && t.r === 7) return 'low7';
  return t.r;
}

function view(room, player) {
  var v = {
    t: 'state', code: room.code, phase: room.phase,
    settings: { difficulty: room.settings.difficulty, inv3: room.settings.inv3, seven: room.settings.seven, bots: room.settings.bots },
    youHost: room.host === player
  };
  if (room.phase === 'lobby') {
    v.lobby = room.players.map(function (p) {
      return { name: p.name, host: p === room.host, you: p === player, here: !!p.ws };
    });
    v.canStart = room.players.length + room.settings.bots >= 2;
    return v;
  }
  var g = room.g, me = seatOf(room, player);
  v.you = me;
  v.seats = room.seats.map(function (s, i) {
    var gp = g.players[i];
    return {
      name: s.name, bot: !!s.bot, away: !s.bot && !s.player.ws, out: gp.out,
      hand: gp.hand.length, up: gp.up.length, down: gp.down.length, ready: gp.up.length === 3
    };
  });
  if (me >= 0) {
    var mine = g.players[me];
    v.mine = { hand: mine.hand, up: mine.up, down: mine.down.length };
    v.zone = E.zoneOf(mine);
    if (room.phase === 'play' && g.cur === me && (v.zone === 'hand' || v.zone === 'up')) {
      v.legal = E.legalRanks(g, me);
    }
  }
  v.draw = g.draw.length;
  v.pile = g.pile;
  v.cur = g.cur;
  v.bonus = g.bonus;
  v.need = needOf(g);
  v.log = g.log.slice(-5);
  v.finished = g.finished;
  v.loser = g.loser;
  return v;
}

function broadcast(room) {
  room.players.forEach(function (p) { if (p.ws) send(p.ws, view(room, p)); });
}

/* ---------------- turn handling for computers and dropped players ---------------- */

function pump(room) {
  if (room.timer) { clearTimeout(room.timer); room.timer = null; }
  if (room.phase !== 'play') return;
  var g = room.g, seat = room.seats[g.cur], delay;
  if (seat.bot) {
    delay = BOT_DELAY;
  } else {
    if (seat.player.ws) return;                       // a connected human decides for themselves
    var gone = seat.player.goneAt || 0;
    delay = Math.max(300, TAKEOVER_MS - (Date.now() - gone));
  }
  var turnSeat = g.cur, turnsAtSchedule = g.turns;
  room.timer = setTimeout(function () {
    room.timer = null;
    if (room.phase !== 'play' || g.cur !== turnSeat || g.turns !== turnsAtSchedule && !seat.bot && seat.player.ws) return;
    var res = E.act(g, turnSeat, E.aiChoose(g, turnSeat));
    if (!res.ok) res = E.act(g, turnSeat, { type: 'pickup' });   // never let a table freeze
    if (!res.ok) { console.error('computer move refused in room ' + room.code); return; }
    afterChange(room);
  }, delay);
}

function afterChange(room) {
  if (room.g && room.g.phase === 'over') room.phase = 'over';
  broadcast(room);
  pump(room);
}

function checkSwapDone(room) {
  var g = room.g;
  if (room.phase !== 'swap') return;
  if (g.players.every(function (p) { return p.up.length === 3; })) {
    E.beginPlay(g);
    room.phase = 'play';
  }
}

/* ---------------- rooms ---------------- */

function removeFromLobby(room, player) {
  room.players = room.players.filter(function (p) { return p !== player; });
  if (!room.players.length) { deleteRoom(room); return; }
  if (room.host === player) {
    room.host = room.players.find(function (p) { return p.ws; }) || room.players[0];
  }
}

function deleteRoom(room) {
  if (room.timer) clearTimeout(room.timer);
  rooms.delete(room.code);
}

function startGame(room) {
  var humans = room.players.slice();
  var taken = new Set(humans.map(function (p) { return p.name.toLowerCase(); }));
  var seats = humans.map(function (p) { return { player: p, bot: false, name: p.name }; });
  var pool = BOT_NAMES.filter(function (n) { return !taken.has(n.toLowerCase()); });
  for (var i = 0; i < room.settings.bots; i++) seats.push({ player: null, bot: true, name: pool[i] });
  room.seats = shuffle(seats);
  room.g = E.newGame({
    players: room.seats.map(function (s) { return { name: s.name, human: false }; }),
    invisible3: room.settings.inv3, seven: room.settings.seven, difficulty: room.settings.difficulty
  });
  room.phase = 'swap';
  room.seats.forEach(function (s, i) {
    if (s.bot || !s.player.ws) E.aiSwap(room.g, i);   // computers, and anyone not connected, lay their own cards
  });
  checkSwapDone(room);
}

/* ---------------- messages from players ---------------- */

function doJoin(ws, m) {
  if (ws.player) return;
  var pid = typeof m.pid === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(m.pid) ? m.pid : null;
  if (!pid) return fail(ws, 'bad_request', 'Something went wrong. Reload the page and try again.');
  var name = cleanName(m.name);
  var room, player;

  if (m.code) {
    var code = String(m.code).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    room = rooms.get(code);
    if (!room) return fail(ws, 'room_not_found', 'There is no room ' + (code || '') + '. Check the code with your friend.');
    player = room.players.find(function (p) { return p.pid === pid; });
    if (!player) {
      if (room.phase === 'lobby') {
        if (room.players.length >= MAX_SEATS) return fail(ws, 'room_full', 'That room is full (4 players).');
        player = newPlayer(pid, uniqueName(room, name));
        room.players.push(player);
        room.settings.bots = Math.min(room.settings.bots, MAX_SEATS - room.players.length);
      } else {
        var away = room.players.find(function (p) { return !p.ws && !p.left && p.name.toLowerCase() === name.toLowerCase(); });
        if (!away) return fail(ws, 'in_progress', 'That game has already started. If you were playing, join again with the same name you used before.');
        player = away;
        player.pid = pid;
      }
    }
  } else {
    if (rooms.size >= MAX_ROOMS) return fail(ws, 'busy', 'The server is full right now. Try again in a few minutes.');
    var fresh = makeCode();
    if (!fresh) return fail(ws, 'busy', 'Could not make a room. Try again.');
    player = newPlayer(pid, name);
    room = {
      code: fresh, players: [player], host: player, phase: 'lobby',
      settings: { difficulty: 'normal', inv3: false, seven: false, bots: 1 },
      seats: [], g: null, timer: null, idleSince: null
    };
    rooms.set(fresh, room);
  }

  if (player.ws && player.ws !== ws) {                 // same player opened a second tab: the new one wins
    var old = player.ws;
    old.player = null; old.room = null;
    fail(old, 'replaced', 'This game was opened in another tab.');
    try { old.close(); } catch (e) { /* already closed */ }
  }
  player.ws = ws; player.goneAt = null; player.left = false;
  ws.player = player; ws.room = room;
  room.idleSince = null;
  send(ws, { t: 'joined', code: room.code });
  broadcast(room);
  pump(room);
}

function onMessage(ws, data) {
  var now = Date.now();
  ws.hits = (ws.hits || []).filter(function (t) { return now - t < 5000; });
  ws.hits.push(now);
  if (ws.hits.length > 60) { ws.close(1008, 'slow down'); return; }
  var m;
  try { m = JSON.parse(data.toString()); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'join') return doJoin(ws, m);

  var player = ws.player, room = ws.room;
  if (!player || !room) return fail(ws, 'not_joined', 'Join a room first.');
  var isHost = room.host === player;

  function ids() {
    if (!Array.isArray(m.ids) || m.ids.length > 8) return null;
    for (var i = 0; i < m.ids.length; i++) if (!Number.isInteger(m.ids[i])) return null;
    return m.ids;
  }

  switch (m.t) {
    case 'settings': {
      if (!isHost || room.phase !== 'lobby') return;
      var s = room.settings;
      if (DIFFS.indexOf(m.difficulty) >= 0) s.difficulty = m.difficulty;
      if (typeof m.inv3 === 'boolean') s.inv3 = m.inv3;
      if (typeof m.seven === 'boolean') s.seven = m.seven;
      if (Number.isInteger(m.bots)) s.bots = Math.max(0, Math.min(MAX_SEATS - room.players.length, m.bots));
      return broadcast(room);
    }
    case 'start': {
      if (!isHost || room.phase !== 'lobby') return;
      if (room.players.length + room.settings.bots < 2) return fail(ws, 'need_players', 'You need at least 2 players. Add a computer or wait for a friend.');
      startGame(room);
      return afterChange(room);
    }
    case 'swap': {
      if (room.phase !== 'swap') return;
      var sid = ids(), seat = seatOf(room, player);
      if (!sid || seat < 0) return;
      if (!E.swapUp(room.g, seat, sid).ok) return fail(ws, 'illegal', 'Pick 3 cards from your hand.');
      checkSwapDone(room);
      return afterChange(room);
    }
    case 'play':
    case 'pickup':
    case 'down':
    case 'end': {
      if (room.phase !== 'play') return;
      var me = seatOf(room, player);
      if (me < 0 || room.g.cur !== me) return;
      var a = { type: m.t };
      if (m.t === 'play') { a.ids = ids(); if (!a.ids) return; }
      if (m.t === 'down') { if (!Number.isInteger(m.idx)) return; a.idx = m.idx; }
      var res = E.act(room.g, me, a);
      if (!res.ok) return fail(ws, 'illegal', 'That move is not allowed right now.');
      return afterChange(room);
    }
    case 'lobby': {                                     // host sends everyone back to the lobby after a game
      if (!isHost || room.phase !== 'over') return;
      room.players = room.players.filter(function (p) { return p.ws; });
      room.phase = 'lobby'; room.g = null; room.seats = [];
      room.settings.bots = Math.min(room.settings.bots, MAX_SEATS - room.players.length);
      return broadcast(room);
    }
    case 'leave': {
      player.left = true;
      ws.close(1000, 'left');
      return;
    }
  }
}

function onClose(ws) {
  var room = ws.room, player = ws.player;
  if (!room || !player || player.ws !== ws) return;
  player.ws = null;
  player.goneAt = Date.now();
  if (room.phase === 'lobby') {
    removeFromLobby(room, player);
    if (rooms.has(room.code)) broadcast(room);
    return;
  }
  if (room.phase === 'swap') {
    var seat = seatOf(room, player);
    if (seat >= 0 && room.g.players[seat].up.length < 3) E.aiSwap(room.g, seat);
    checkSwapDone(room);
  }
  broadcast(room);
  pump(room);
}

/* ---------------- http + websocket ---------------- */

const server = http.createServer(function (req, res) {
  var url = (req.url || '/').split('?')[0];
  var headers = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer'
  };
  if (url === '/healthz') {
    res.writeHead(200, Object.assign({ 'content-type': 'text/plain' }, headers));
    return res.end('ok');
  }
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, Object.assign({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
      'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; img-src 'self' data:; base-uri 'none'; form-action 'none'"
    }, headers));
    return res.end(INDEX_HTML);
  }
  res.writeHead(404, Object.assign({ 'content-type': 'text/plain' }, headers));
  res.end('Not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

server.on('upgrade', function (req, socket, head) {
  var url = (req.url || '').split('?')[0];
  var origin = req.headers.origin;
  var okOrigin = true;
  if (origin) {
    try { okOrigin = new URL(origin).host === req.headers.host; } catch (e) { okOrigin = false; }
  }
  if (url !== '/ws' || !okOrigin) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, function (ws) { wss.emit('connection', ws, req); });
});

wss.on('connection', function (ws) {
  ws.isAlive = true;
  ws.on('pong', function () { ws.isAlive = true; });
  ws.on('message', function (data) { onMessage(ws, data); });
  ws.on('close', function () { onClose(ws); });
  ws.on('error', function () { /* the close handler cleans up */ });
});

// Keeps connections open through proxies and finds dead ones.
setInterval(function () {
  wss.clients.forEach(function (ws) {
    if (ws.isAlive === false) { ws.terminate(); return; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* closing */ }
  });
}, FAST ? 500 : 25000).unref();

// Removes rooms that nobody has been in for a while.
setInterval(function () {
  var now = Date.now();
  rooms.forEach(function (room) {
    if (room.players.some(function (p) { return p.ws; })) { room.idleSince = null; return; }
    if (!room.idleSince) room.idleSince = now;
    else if (now - room.idleSince > ROOM_IDLE_MS) deleteRoom(room);
  });
}, SWEEP_MS).unref();

module.exports = { server: server, rooms: rooms };

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', function () {
    console.log('Palace server listening on port ' + PORT);
  });
  process.on('SIGTERM', function () { server.close(function () { process.exit(0); }); });
}
