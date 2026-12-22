/* Palace rules engine. Pure logic, no UI. Runs in the browser and in Node. */
(function (root) {
  'use strict';

  var SUITS = ['S', 'H', 'D', 'C'];
  var SUIT_GLYPH = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };
  var LABELS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  function RANK_LABEL(r) { return LABELS[r] || String(r); }
  function fmt(cards) {
    return cards.map(function (c) { return RANK_LABEL(c.r) + SUIT_GLYPH[c.s]; }).join(' ');
  }

  function makeDeck() {
    var d = [], id = 0;
    SUITS.forEach(function (s) {
      for (var r = 2; r <= 14; r++) d.push({ id: id++, r: r, s: s });
    });
    return d;
  }

  function shuffle(a, rng) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* opts: { players: [{name, human}], invisible3, seven, rng } */
  function newGame(opts) {
    var rng = opts.rng || Math.random;
    var deck = shuffle(makeDeck(), rng);
    var players = opts.players.map(function (p) {
      return { name: p.name, human: !!p.human, hand: [], up: [], down: [], out: false };
    });
    players.forEach(function (p) {
      p.down = deck.splice(0, 3);
      p.hand = deck.splice(0, 6);
    });
    return {
      players: players, draw: deck, pile: [], burned: [], cur: 0,
      phase: 'swap', rules: { invisible3: !!opts.invisible3, seven: !!opts.seven },
      finished: [], log: [], rng: rng, turns: 0, loser: null,
      difficulty: opts.difficulty || 'casual', // casual | normal | hard
      bonus: null // rank the current player may still add after drawing a match, else null
    };
  }

  function nameOf(g, pi) { var p = g.players[pi]; return p.human ? 'You' : p.name; }
  function say(g, text) { g.log.push(text); }

  /* ---------- setup / swap phase ---------- */

  function strength(g, r) {
    if (r === 2) return 20;
    if (r === 10) return 19;
    return r;
  }

  function swapUp(g, pi, ids) {
    var p = g.players[pi];
    if (g.phase !== 'swap' || p.up.length) return { ok: false };
    if (!ids || ids.length !== 3 || new Set(ids).size !== 3) return { ok: false };
    var chosen = ids.map(function (id) { return p.hand.find(function (c) { return c.id === id; }); });
    if (chosen.some(function (c) { return !c; })) return { ok: false };
    p.hand = p.hand.filter(function (c) { return chosen.indexOf(c) < 0; });
    p.up = chosen;
    return { ok: true };
  }

  /* AI keeps its strongest cards face-up (played last) and low cards in hand (played first). */
  function aiSwap(g, pi) {
    var p = g.players[pi];
    var sorted = p.hand.slice().sort(function (a, b) { return strength(g, b.r) - strength(g, a.r); });
    return swapUp(g, pi, sorted.slice(0, 3).map(function (c) { return c.id; }));
  }

  function lowKey(r) { return r === 2 ? 99 : r; }

  function beginPlay(g) {
    var best = 1e9, who = 0;
    g.players.forEach(function (p, i) {
      p.hand.forEach(function (c) {
        if (lowKey(c.r) < best) { best = lowKey(c.r); who = i; }
      });
    });
    g.phase = 'play';
    g.cur = who;
    say(g, nameOf(g, who) + (g.players[who].human ? ' go first' : ' goes first'));
  }

  /* ---------- rules ---------- */

  function zoneOf(p) {
    if (p.hand.length) return 'hand';
    if (p.up.length) return 'up';
    if (p.down.length) return 'down';
    return 'none';
  }

  /* The card that the next play must beat. 3s may be see-through, a 2 resets the pile. */
  function effTop(g) {
    for (var i = g.pile.length - 1; i >= 0; i--) {
      var c = g.pile[i];
      if (g.rules.invisible3 && c.r === 3) continue;
      return c;
    }
    return null;
  }

  function canPlayRank(g, r) {
    if (r === 2 || r === 10) return true;
    if (g.rules.invisible3 && r === 3) return true;
    var t = effTop(g);
    if (!t || t.r === 2) return true;
    if (g.rules.seven && t.r === 7) return r <= 7;
    return r >= t.r;
  }

  /* canPlayRank plus the bonus restriction: after a matching draw you may only add that rank. */
  function isLegal(g, r) {
    if (g.bonus !== null && r !== g.bonus) return false;
    return canPlayRank(g, r);
  }

  function legalRanks(g, pi) {
    var p = g.players[pi], z = zoneOf(p);
    if (z !== 'hand' && z !== 'up') return [];
    var seen = {};
    p[z].forEach(function (c) { if (isLegal(g, c.r)) seen[c.r] = true; });
    return Object.keys(seen).map(Number);
  }

  function goesAgain(g, pi) {
    say(g, g.players[pi].human ? 'You go again' : g.players[pi].name + ' goes again');
  }

  function topFourSame(pile) {
    if (pile.length < 4) return false;
    var r = pile[pile.length - 1].r;
    for (var i = 1; i < 4; i++) if (pile[pile.length - 1 - i].r !== r) return false;
    return true;
  }

  function advance(g) {
    var n = g.players.length;
    do { g.cur = (g.cur + 1) % n; } while (g.players[g.cur].out);
  }

  function activeCount(g) {
    return g.players.filter(function (p) { return !p.out; }).length;
  }

  function checkOut(g, pi) {
    var p = g.players[pi];
    if (p.hand.length || p.up.length || p.down.length) return;
    p.out = true;
    g.finished.push(pi);
    say(g, nameOf(g, pi) + (p.human ? ' are out!' : ' is out!'));
    if (activeCount(g) <= 1) {
      g.phase = 'over';
      g.players.forEach(function (q, i) {
        if (!q.out) { g.loser = i; g.finished.push(i); }
      });
    }
  }

  function place(g, pi, cards, zone, verb) {
    var p = g.players[pi];
    g.bonus = null;
    p[zone] = p[zone].filter(function (c) { return cards.indexOf(c) < 0; });
    cards.forEach(function (c) { g.pile.push(c); });
    say(g, nameOf(g, pi) + ' ' + verb + ' ' + fmt(cards));
    var drew = [];
    if (zone === 'hand') {
      while (p.hand.length < 3 && g.draw.length) {
        var d = g.draw.pop();
        p.hand.push(d);
        drew.push(d);
      }
    }
    var r = cards[0].r;
    var again = false, burn = false;
    if (r === 10) { burn = true; say(g, '10 burns the pile'); }
    else if (topFourSame(g.pile)) { burn = true; say(g, 'Four of a kind burns the pile'); }
    else if (r === 2) { again = true; say(g, 'Pile reset: anything goes'); }
    if (burn) {
      again = true;
      g.pile.forEach(function (c) { g.burned.push(c); });
      g.pile = [];
    }
    checkOut(g, pi);
    g.turns++;
    if (g.phase === 'over') return;
    if (p.out) { advance(g); return; }
    if (again) { goesAgain(g, pi); return; } // 2s and burns give another turn
    if (drew.some(function (c) { return c.r === r; })) {
      g.bonus = r; // drew a match: still your turn, you may add it
      say(g, nameOf(g, pi) + ' drew another ' + RANK_LABEL(r));
      return;
    }
    advance(g);
  }

  /* Decline the bonus play after drawing a match. */
  function endTurn(g, pi) {
    if (g.phase !== 'play' || g.cur !== pi || g.bonus === null) return { ok: false, err: 'nothing to end' };
    g.bonus = null;
    advance(g);
    return { ok: true };
  }

  function play(g, pi, ids) {
    if (g.phase !== 'play' || g.cur !== pi) return { ok: false, err: 'not your turn' };
    var p = g.players[pi], z = zoneOf(p);
    if (z !== 'hand' && z !== 'up') return { ok: false, err: 'wrong zone' };
    if (!ids || !ids.length || new Set(ids).size !== ids.length) return { ok: false, err: 'bad selection' };
    var cards = ids.map(function (id) { return p[z].find(function (c) { return c.id === id; }); });
    if (cards.some(function (c) { return !c; })) return { ok: false, err: 'card not available' };
    var r = cards[0].r;
    if (cards.some(function (c) { return c.r !== r; })) return { ok: false, err: 'mixed ranks' };
    if (!canPlayRank(g, r)) return { ok: false, err: 'too low' };
    if (g.bonus !== null && r !== g.bonus) return { ok: false, err: 'only the matching rank now' };
    place(g, pi, cards, z, 'played');
    return { ok: true };
  }

  function pickup(g, pi) {
    if (g.phase !== 'play' || g.cur !== pi) return { ok: false, err: 'not your turn' };
    var p = g.players[pi], z = zoneOf(p);
    if (z !== 'hand' && z !== 'up') return { ok: false, err: 'wrong zone' };
    // You may pick up on purpose, even with a legal play, as long as you are not mid-bonus.
    if (g.bonus !== null) return { ok: false, err: 'finish the bonus play first' };
    if (!g.pile.length) return { ok: false, err: 'the pile is empty' };
    var n = g.pile.length;
    g.pile.forEach(function (c) { p.hand.push(c); });
    g.pile = [];
    say(g, nameOf(g, pi) + ' picked up ' + n + ' card' + (n === 1 ? '' : 's'));
    g.turns++;
    advance(g);
    return { ok: true };
  }

  function playDown(g, pi, idx) {
    if (g.phase !== 'play' || g.cur !== pi) return { ok: false, err: 'not your turn' };
    var p = g.players[pi];
    if (zoneOf(p) !== 'down') return { ok: false, err: 'wrong zone' };
    var c = p.down[idx];
    if (!c) return { ok: false, err: 'no such card' };
    if (canPlayRank(g, c.r)) {
      place(g, pi, [c], 'down', 'flipped');
    } else {
      var n = g.pile.length;
      p.down.splice(idx, 1);
      p.hand.push(c);
      g.pile.forEach(function (x) { p.hand.push(x); });
      g.pile = [];
      say(g, nameOf(g, pi) + ' flipped ' + fmt([c]) + ', too low, and picked up ' + (n + 1) + ' cards');
      g.turns++;
      advance(g);
    }
    return { ok: true };
  }

  /* ---------- computer player ---------- */

  /* How much the pile is worth picking up: power cards (2, 10, see-through 3) and high cards. */
  function pileValue(g) {
    var v = 0, power = 0;
    g.pile.forEach(function (c) {
      if (c.r === 2 || c.r === 10 || (g.rules.invisible3 && c.r === 3)) { v += 3; power++; }
      else if (c.r >= 13) v += 2;
      else if (c.r >= 11) v += 1;
    });
    return { v: v, power: power };
  }

  /* Taking the pile on purpose. Casual never does, Normal rarely, Hard when the pile is worth it. */
  function wantsPickup(g, pi) {
    var d = g.difficulty;
    if (d !== 'normal' && d !== 'hard') return false;
    var p = g.players[pi], n = g.pile.length;
    if (g.bonus !== null || n < 4) return false;
    if (g.pile[n - 1].r === 2) return false;             // just reset: anything goes, no need
    if (p.hand.length + p.up.length + p.down.length <= 4) return false; // close to going out
    if (p.hand.length + n > 10) return false;            // don't bury yourself in cards
    var s = pileValue(g);
    if (d === 'hard') return s.power >= 2 || s.v >= 8;
    return s.v >= 9 && g.rng() < 0.15;                   // normal: sometimes, if at all
  }

  function aiChoose(g, pi) {
    var p = g.players[pi], z = zoneOf(p);
    if (z === 'down') return { type: 'down', idx: Math.floor(g.rng() * p.down.length) };
    if (g.bonus !== null) {
      // Drew a match: add every card of that rank.
      return { type: 'play', ids: p.hand.filter(function (c) { return c.r === g.bonus; }).map(function (c) { return c.id; }) };
    }
    if (wantsPickup(g, pi)) return { type: 'pickup' };
    var groups = {};
    p[z].forEach(function (c) { (groups[c.r] = groups[c.r] || []).push(c); });
    var playable = Object.keys(groups).map(Number).filter(function (r) { return canPlayRank(g, r); });
    if (!playable.length) return { type: 'pickup' };
    function special(r) { return r === 2 || r === 10 || (g.rules.invisible3 && r === 3); }
    var normals = playable.filter(function (r) { return !special(r); }).sort(function (a, b) { return a - b; });
    // With the 7 rule on, a 7 forces the next player low, so hold it back when there is another choice.
    if (g.rules.seven && normals.length > 1) {
      normals = normals.filter(function (r) { return r !== 7; });
    }
    var r;
    if (normals.length > 1 && g.rng() < 0.15) r = normals[Math.floor(g.rng() * normals.length)];
    else if (normals.length) r = normals[0];
    else if (playable.indexOf(10) >= 0 && g.pile.length >= 4) r = 10;
    else if (g.rules.invisible3 && playable.indexOf(3) >= 0) r = 3;
    else if (playable.indexOf(2) >= 0) r = 2;
    else r = playable.indexOf(10) >= 0 ? 10 : playable[0];
    return { type: 'play', ids: groups[r].map(function (c) { return c.id; }) };
  }

  function act(g, pi, a) {
    if (a.type === 'play') return play(g, pi, a.ids);
    if (a.type === 'pickup') return pickup(g, pi);
    if (a.type === 'down') return playDown(g, pi, a.idx);
    if (a.type === 'end') return endTurn(g, pi);
    return { ok: false };
  }

  function totalCards(g) {
    var n = g.draw.length + g.pile.length + g.burned.length;
    g.players.forEach(function (p) { n += p.hand.length + p.up.length + p.down.length; });
    return n;
  }

  var api = {
    newGame: newGame, swapUp: swapUp, aiSwap: aiSwap, beginPlay: beginPlay,
    zoneOf: zoneOf, effTop: effTop, canPlayRank: canPlayRank, isLegal: isLegal, legalRanks: legalRanks,
    play: play, pickup: pickup, playDown: playDown, endTurn: endTurn, aiChoose: aiChoose, act: act,
    totalCards: totalCards, fmt: fmt, RANK_LABEL: RANK_LABEL, SUIT_GLYPH: SUIT_GLYPH
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Palace = api;
})(typeof window !== 'undefined' ? window : this);
