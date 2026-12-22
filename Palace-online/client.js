(function () {
  'use strict';

  var app = document.getElementById('app');
  var banner = document.getElementById('banner');
  var roomTag = document.getElementById('roomTag');
  var leaveBtn = document.getElementById('leaveBtn');
  var musicBtn = document.getElementById('musicBtn');

  var SUIT_GLYPH = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var RANK_NAME = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };
  var RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  var DIFF_HINT = {
    casual: 'The computers always play when they can. They never take the pile on purpose.',
    normal: 'The computers now and then take a big pile that has good cards in it.',
    hard: 'The computers take any pile that is worth having.'
  };

  /* ---------------- storage that may be unavailable ---------------- */
  function sget(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  function lget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lset(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }

  function makePid() {
    var s = '';
    try {
      var a = new Uint8Array(12); crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    } catch (e) {
      for (var j = 0; j < 24; j++) s += Math.floor(Math.random() * 16).toString(16);
    }
    return s;
  }
  var pid = sget('palace-pid');
  if (!pid) { pid = makePid(); sset('palace-pid', pid); }

  /* ---------------- state ---------------- */
  var S = null;                 // latest state from the server
  var ws = null, wantOpen = false, joinedOnce = false, attempts = 0, retryTimer = null;
  var currentCode = null, connecting = false;
  var nameVal = lget('palace-name') || '';
  var codeVal = '';
  var inviteCode = '';
  var errorMsg = '';
  var sel = [], showPile = false, confirmPick = false, confirmLeave = false;
  var flashMsg = '', flashTimer = null, copied = false, lastPhase = null;

  /* ---------------- helpers ---------------- */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function glyph(s) { return SUIT_GLYPH[s] + '\uFE0E'; }
  function rl(r) { return RANK_LABEL[r] || String(r); }
  function fmt(cards) { return cards.map(function (c) { return rl(c.r) + SUIT_GLYPH[c.s]; }).join(' '); }
  function sortKey(c) { return (c.r === 2 ? 15 : c.r) * 10 + 'SHDC'.indexOf(c.s); }
  function sorted(a) { return a.slice().sort(function (x, y) { return sortKey(x) - sortKey(y); }); }
  function ordinal(n) { return n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'); }
  function mySeat() { return S && S.seats && S.you >= 0 ? S.seats[S.you] : null; }
  function isLegal(r) { return !!S.legal && S.legal.indexOf(r) >= 0; }
  function inviteUrl() { return location.origin + location.pathname + '?room=' + currentCode; }

  function setFlash(msg) {
    flashMsg = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { flashMsg = ''; render(); }, 3200);
    render();
  }

  /* ---------------- connection ---------------- */
  function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }

  function openSocket() {
    clearTimeout(retryTimer);
    if (ws) { try { ws.onclose = null; ws.onmessage = null; ws.close(); } catch (e) { /* ignore */ } }
    var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    try { ws = new WebSocket(url); } catch (e) { onSocketLost(); return; }
    ws.onopen = function () {
      attempts = 0;
      var m = { t: 'join', pid: pid, name: nameVal.trim() };
      if (currentCode) m.code = currentCode;
      ws.send(JSON.stringify(m));
    };
    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      onServerMessage(m);
    };
    ws.onclose = onSocketLost;
  }

  function onSocketLost() {
    if (!wantOpen) return;
    attempts++;
    if (!joinedOnce && attempts > 8) {
      wantOpen = false; connecting = false;
      errorMsg = 'Could not reach the game server. Check your connection and try again.';
      render();
      return;
    }
    if (joinedOnce) setBanner('Reconnecting\u2026');
    retryTimer = setTimeout(openSocket, Math.min(5000, 600 * attempts));
  }

  function setBanner(text) {
    banner.textContent = text || '';
    banner.hidden = !text;
  }

  function stopSession(message) {
    wantOpen = false; joinedOnce = false; connecting = false; currentCode = null; S = null;
    clearTimeout(retryTimer);
    if (ws) { try { ws.onclose = null; ws.close(); } catch (e) { /* ignore */ } ws = null; }
    sset('palace-room', null);
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    sel = []; showPile = false; confirmPick = false; confirmLeave = false;
    errorMsg = message || '';
    setBanner('');
    render();
  }

  function startJoin(code) {
    if (!nameVal.trim()) { errorMsg = 'Type a screen name first.'; render(); var n = document.getElementById('name'); if (n) n.focus(); return; }
    lset('palace-name', nameVal.trim());
    errorMsg = '';
    currentCode = code || null;
    connecting = true; wantOpen = true; attempts = 0; joinedOnce = false;
    render();
    openSocket();
  }

  function onServerMessage(m) {
    if (m.t === 'joined') {
      joinedOnce = true; connecting = false; currentCode = m.code;
      sset('palace-room', m.code);
      try { history.replaceState(null, '', location.pathname + '?room=' + m.code); } catch (e) { /* ignore */ }
      setBanner('');
      return;
    }
    if (m.t === 'state') {
      var was = S;
      S = m; connecting = false; setBanner('');
      if (!was || was.phase !== S.phase) { sel = []; showPile = false; confirmPick = false; }
      pruneSel();
      render();
      return;
    }
    if (m.t === 'error') {
      if (m.code === 'illegal' || m.code === 'need_players') { setFlash(m.msg); return; }
      if (m.code === 'replaced') { stopSession(m.msg); return; }
      // could not join (or rejoin) the room
      stopSession(m.code === 'room_not_found' && joinedOnce ? 'That game has ended.' : m.msg);
    }
  }

  /* ---------------- selection ---------------- */
  function allMine() { return S && S.mine ? S.mine.hand.concat(S.mine.up) : []; }
  function pruneSel() {
    if (!S || !S.mine) { sel = []; return; }
    if (S.phase === 'play' && S.cur !== S.you) { sel = []; confirmPick = false; }
    var have = {};
    allMine().forEach(function (c) { have[c.id] = true; });
    sel = sel.filter(function (id) { return have[id]; });
  }
  function findCard(id) {
    var all = allMine();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  /* ---------------- cards ---------------- */
  function cardHtml(c, o) {
    o = o || {};
    var red = (c.s === 'H' || c.s === 'D') ? ' red' : '';
    var cls = 'card' + red + (o.sel ? ' sel' : '') + (o.dim ? ' dim' : '') + (o.extra ? ' ' + o.extra : '');
    var tag = o.act ? 'button' : 'div';
    var attrs = o.act ? ' type="button" data-act="' + o.act + '" data-id="' + c.id + '"' + (o.sel ? ' aria-pressed="true"' : '') + (o.dim ? ' aria-disabled="true"' : '') : '';
    return '<' + tag + ' class="' + cls + '"' + attrs + ' aria-label="' + RANK_NAME[c.r] + ' of ' + SUIT_NAME[c.s] + '">' +
      '<span class="c-tl"><b>' + rl(c.r) + '</b><i>' + glyph(c.s) + '</i></span>' +
      '<span class="c-mid">' + glyph(c.s) + '</span></' + tag + '>';
  }
  function backHtml(extra, idx, act) {
    if (act) return '<button type="button" class="card back ' + (extra || '') + '" data-act="down" data-idx="' + idx + '" aria-label="Face-down card, tap to flip"></button>';
    return '<div class="card back ' + (extra || '') + '" aria-hidden="true"></div>';
  }

  // down: number of face-down cards; ups: my top cards (or null when hidden); upCount: how many top cards remain
  function slotsHtml(down, ups, upCount, o) {
    var n = Math.max(down, upCount), h = '';
    for (var i = 0; i < n; i++) {
      h += '<div class="slot">';
      if (i < down) h += backHtml('dn', i, o.flipDown);
      if (i < upCount) {
        if (ups) {
          var c = ups[i];
          h += cardHtml(c, { extra: 'upc', act: o.playUp ? 'card' : null, sel: sel.indexOf(c.id) >= 0, dim: o.playUp && !isLegal(c.r) });
        } else h += backHtml('upc', i, false);
      }
      h += '</div>';
    }
    return '<div class="slots">' + (h || '<span class="hand-empty">No cards left</span>') + '</div>';
  }

  /* ---------------- screens ---------------- */
  function joinHtml() {
    var h = '<section class="panel"><h2>' + (inviteCode ? 'You\u2019re invited to play Palace' : 'Play Palace with friends') + '</h2>';
    if (errorMsg) h += '<p class="err" role="alert">' + esc(errorMsg) + '</p>';
    h += '<label class="field"><span>Your screen name</span><input type="text" id="name" maxlength="16" autocomplete="nickname" autocapitalize="words" placeholder="e.g. Sam" value="' + esc(nameVal) + '"></label>';
    if (connecting) {
      h += '<p class="wait" aria-live="polite">Connecting\u2026 if the game hasn\u2019t been opened in a while, the server can take up to a minute to wake up.</p>';
    } else if (inviteCode) {
      h += '<button class="btn primary" type="button" data-act="join" data-code="' + esc(inviteCode) + '">Join room ' + esc(inviteCode) + '</button>' +
        '<button class="btn ghost" type="button" data-act="newroom">Make my own room instead</button>';
    } else {
      h += '<button class="btn primary" type="button" data-act="create">Create a room</button>' +
        '<div class="or">or join a friend</div>' +
        '<div class="joinrow"><input type="text" id="code" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" value="' + esc(codeVal) + '" aria-label="Room code">' +
        '<button class="btn" type="button" data-act="join">Join</button></div>';
    }
    h += '<details><summary>How Palace works</summary><ul>' +
      '<li>Everyone gets 3 cards face-down, then 6 in hand. You place 3 of those on top of the face-down ones. Opponents can\u2019t see your top cards.</li>' +
      '<li>Play a card equal to or higher than the top of the pile. Several cards of the same rank can go together. Then draw back up to 3.</li>' +
      '<li><b>2</b> resets the pile and you go again. <b>10</b> burns it and you go again. <b>Four of a kind</b> on top burns it too.</li>' +
      '<li>If the card you draw matches the rank you just played, it\u2019s still your turn and you can play it too.</li>' +
      '<li>If you can\u2019t play, you pick up the whole pile. You can also pick it up on purpose. Tap \u201cView pile\u201d to look through it first.</li>' +
      '<li>Empty hand and draw pile: play your top cards, then flip the face-down ones blind.</li>' +
      '<li>Get rid of every card. The last player holding cards loses.</li>' +
      '</ul></details></section>';
    return h;
  }

  function summaryText(st) {
    var r = [];
    r.push(st.difficulty.charAt(0).toUpperCase() + st.difficulty.slice(1));
    if (st.inv3) r.push('3s invisible');
    if (st.seven) r.push('7s send it low');
    return r.join(' \u00b7 ');
  }

  function lobbyHtml() {
    var humans = S.lobby.length, st = S.settings;
    var h = '<section class="panel">';
    if (flashMsg) h += '<p class="err" role="alert">' + esc(flashMsg) + '</p>';
    h += '<div class="codebox"><span class="lbl">Room code</span><div class="code">' + esc(S.code) + '</div></div>';
    h += '<div class="copyrow"><input type="text" id="invite" readonly value="' + esc(inviteUrl()) + '" aria-label="Invite link">' +
      '<button class="btn small" type="button" data-act="copy">' + (copied ? 'Copied' : 'Copy link') + '</button>' +
      (navigator.share ? '<button class="btn small" type="button" data-act="share">Share</button>' : '') + '</div>';
    h += '<fieldset><legend>Players (' + humans + ' of 4)</legend><ul class="plist">' +
      S.lobby.map(function (p) {
        return '<li><span class="dot' + (p.here ? '' : ' off') + '"></span><span class="nm">' + esc(p.name) + '</span>' +
          (p.you ? '<span class="tag">You</span>' : '') + (p.host ? '<span class="tag host">Host</span>' : '') + '</li>';
      }).join('') +
      (st.bots ? '<li><span class="dot"></span><span class="nm">' + st.bots + (st.bots === 1 ? ' computer player' : ' computer players') + '</span><span class="tag">Computer</span></li>' : '') +
      '</ul></fieldset>';

    if (S.youHost) {
      var maxBots = 4 - humans;
      h += '<fieldset><legend>Computer players</legend><div class="stepper">' +
        '<button class="btn" type="button" data-act="bots-" aria-label="Fewer computer players"' + (st.bots <= 0 ? ' disabled' : '') + '>\u2212</button>' +
        '<b aria-live="polite">' + st.bots + '</b>' +
        '<button class="btn" type="button" data-act="bots+" aria-label="More computer players"' + (st.bots >= maxBots ? ' disabled' : '') + '>+</button></div></fieldset>';
      h += '<fieldset><legend>Computer skill</legend><div class="opts">' +
        ['casual', 'normal', 'hard'].map(function (d) {
          return '<label><input type="radio" name="diff" value="' + d + '"' + (st.difficulty === d ? ' checked' : '') + '> ' + d.charAt(0).toUpperCase() + d.slice(1) + '</label>';
        }).join('') + '</div><p class="hint">' + DIFF_HINT[st.difficulty] + '</p></fieldset>';
      h += '<fieldset><legend>House rules</legend>' +
        '<label class="rule-row"><input type="checkbox" id="inv3"' + (st.inv3 ? ' checked' : '') + '><div><b>3s are invisible</b><span>A 3 can go on anything. The next player must beat the card underneath it.</span></div></label>' +
        '<label class="rule-row"><input type="checkbox" id="sev"' + (st.seven ? ' checked' : '') + '><div><b>7s send it low</b><span>After a 7, the next player must play a 7 or lower.</span></div></label></fieldset>';
      h += '<button class="btn primary" type="button" data-act="start"' + (S.canStart ? '' : ' disabled') + '>Start game</button>';
      if (!S.canStart) h += '<p class="wait">Add a computer player or wait for a friend to join.</p>';
    } else {
      h += '<p class="sumline">' + esc(summaryText(st)) + '</p>';
      var host = S.lobby.filter(function (p) { return p.host; })[0];
      h += '<p class="wait" aria-live="polite">Waiting for ' + esc(host ? host.name : 'the host') + ' to start the game\u2026</p>';
    }
    return h + '</section>';
  }

  function needText() {
    if (S.need === 'any') return 'Anything goes';
    if (S.need === 'low7') return '7 or lower';
    return rl(S.need) + ' or higher';
  }

  function oppHtml(s, i) {
    var active = S.phase === 'play' && S.cur === i;
    var note = s.out ? 'out' : (s.hand + ' in hand') + (s.bot ? ' \u00b7 computer' : s.away ? ' \u00b7 away' : '');
    return '<div class="opp' + (active ? ' active' : '') + (s.away ? ' away' : '') + '">' +
      '<div class="zone-h"><strong>' + esc(s.name) + '</strong><span>' + note + '</span></div>' +
      slotsHtml(s.down, null, s.up, {}) + '</div>';
  }

  function statusText(myTurn, noPlay) {
    var me = mySeat(), zone = S.zone;
    if (S.phase === 'swap') {
      if (!me || me.up < 3) return 'Choose 3 cards to place on top of your face-down cards. Opponents can\u2019t see them. Strong cards (2s, 10s, high cards) do well there, since you play them last.';
      var waiting = S.seats.filter(function (s) { return !s.bot && s.up < 3; }).map(function (s) { return s.name; });
      return waiting.length ? 'Waiting for ' + esc(waiting.join(', ')) + ' to place their cards\u2026' : 'Starting\u2026';
    }
    if (me && me.out) return 'You\u2019re out. Watching the rest of the game.';
    if (!myTurn) {
      var cur = S.seats[S.cur];
      if (!cur) return '';
      if (cur.away) return esc(cur.name) + ' is away. The computer is playing for them.';
      return esc(cur.name) + (cur.bot ? ' is thinking\u2026' : ' is playing\u2026');
    }
    if (zone === 'down') return 'Only face-down cards left. Tap one to flip it.';
    if (S.bonus !== null) return 'You drew another ' + rl(S.bonus) + '. Play it now, or end your turn.';
    if (noPlay) return 'You can\u2019t beat the pile. Pick it up.';
    return 'Your turn. Play ' + needText().toLowerCase() + '.';
  }

  function ordinalName(idx) { return S.seats[idx] ? S.seats[idx].name : '?'; }

  function gameHtml() {
    var me = mySeat();
    if (!me) return '<section class="panel"><h2>Spectating</h2><p class="wait">You are not seated in this game.</p></section>';
    var swap = S.phase === 'swap', over = S.phase === 'over';
    var myTurn = S.phase === 'play' && S.cur === S.you && !me.out;
    var zone = S.zone, legal = S.legal || [];
    var noPlay = myTurn && (zone === 'hand' || zone === 'up') && legal.length === 0;
    var html = '';

    html += '<div class="opps">' + S.seats.map(function (s, i) { return i === S.you ? '' : oppHtml(s, i); }).join('') + '</div>';

    if (!S.pile.length) showPile = false;
    var top = S.pile.length ? S.pile[S.pile.length - 1] : null;
    var feed = '<div class="log" aria-label="Recent moves">' +
      S.log.slice(-3).reverse().map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('') + '</div>';
    var side = '';
    if (S.phase === 'play') {
      side += '<div class="need">Next card: ' + needText() + '<small>2 and 10 always work' + (S.settings.inv3 ? ', and so does 3' : '') + '</small></div>';
    }
    if (S.pile.length) {
      side += '<button class="btn small" type="button" data-act="viewpile" aria-expanded="' + showPile + '">' + (showPile ? 'Hide pile' : 'View pile (' + S.pile.length + ')') + '</button>';
    }
    html += '<div class="mid">' + feed + '<div class="piles">' +
      '<div class="pilebox"><div style="position:relative">' + (S.draw ? '<div class="card back stack"></div><span class="badge">' + S.draw + '</span>' : '<div class="card empty"></div>') + '</div><span class="lbl">Draw</span></div>' +
      '<div class="pilebox"><div style="position:relative">' + (top ? cardHtml(top) + '<span class="badge">' + S.pile.length + '</span>' : '<div class="card empty"></div>') + '</div><span class="lbl">Pile</span></div>' +
      '</div><div class="side">' + side + '</div></div>';

    if (showPile && S.pile.length) {
      html += '<div class="pilepanel"><div class="pile-h">Everything in the pile, newest card first</div><div class="pilecards">' +
        S.pile.slice().reverse().map(function (c) { return cardHtml(c); }).join('') + '</div></div>';
    }

    if (!over) {
      html += '<div class="status" aria-live="polite">' + (flashMsg ? esc(flashMsg) : statusText(myTurn, noPlay)) + '</div>';
    }

    // my area
    var chosen = swap ? sel.map(findCard).filter(Boolean) : [];
    var locked = swap && S.mine.up.length === 3;
    var handCards = swap && !locked ? S.mine.hand.filter(function (c) { return sel.indexOf(c.id) < 0; }) : S.mine.hand;
    html += '<div class="me' + (myTurn ? ' active' : '') + '">';
    html += '<div class="zone-h"><strong>' + esc(me.name) + ' (you)</strong><span>' +
      (swap && !locked ? sel.length + ' of 3 on top' : me.out ? 'out' : S.mine.hand.length + ' in hand') + '</span></div>';
    if (swap && !locked) {
      var prev = '';
      for (var i = 0; i < 3; i++) {
        var c = chosen[i];
        prev += '<div class="slot">' + backHtml('dn', i, false) + (c ? cardHtml(c, { extra: 'upc', act: 'card' }) : '') + '</div>';
      }
      html += '<div class="slots">' + prev + '</div>';
    } else {
      html += slotsHtml(S.mine.down, S.mine.up, S.mine.up.length, { playUp: myTurn && zone === 'up', flipDown: myTurn && zone === 'down' });
    }
    var shown = sorted(handCards);
    var handLive = (swap && !locked) || (myTurn && zone === 'hand');
    html += '<div class="hand' + (shown.length > 6 ? ' tight' : '') + '">' + (shown.length ? shown.map(function (c) {
      return cardHtml(c, { act: handLive ? 'card' : null, sel: !swap && sel.indexOf(c.id) >= 0, dim: !swap && handLive && !isLegal(c.r) });
    }).join('') : '<span class="hand-empty">' + (swap ? 'All three chosen' : 'Hand is empty') + '</span>') + '</div>';
    html += '</div>';

    // actions
    if (swap && !locked) {
      html += '<div class="actions"><button class="btn primary" type="button" data-act="lock"' + (sel.length === 3 ? '' : ' disabled') + '>Place these 3 on top</button></div>';
    } else if (over) {
      var pos = S.finished.indexOf(S.you) + 1;
      var youLost = S.loser === S.you;
      html += '<section class="panel over"><h2>' + (youLost ? 'You\u2019re stuck with the cards' : 'You finished ' + ordinal(pos) + ' of ' + S.seats.length) + '</h2>' +
        '<ol>' + S.finished.map(function (si) {
          return '<li' + (si === S.loser ? ' class="lose"' : '') + '>' + esc(ordinalName(si)) + (si === S.you ? ' (you)' : '') + (si === S.loser ? ' (loses)' : '') + '</li>';
        }).join('') + '</ol>' +
        (S.youHost
          ? '<button class="btn primary" type="button" data-act="again">Back to the lobby</button>'
          : '<p class="meta">Waiting for the host to start another round.</p>') + '</section>';
    } else if (myTurn && zone !== 'down') {
      var selCards = sel.map(findCard).filter(Boolean);
      var okSel = selCards.length > 0 && isLegal(selCards[0].r);
      html += '<div class="actions">' +
        (noPlay
          ? '<button class="btn primary" type="button" data-act="pickup">Pick up the pile (' + S.pile.length + ')</button>'
          : '<button class="btn primary" type="button" data-act="play"' + (okSel ? '' : ' disabled') + '>' + (selCards.length ? 'Play ' + esc(fmt(selCards)) : 'Pick a card to play') + '</button>') +
        (!noPlay && S.bonus === null && S.pile.length
          ? '<button class="btn' + (confirmPick ? ' warn' : '') + '" type="button" data-act="pickup">' + (confirmPick ? 'Tap again to pick up' : 'Pick up pile (' + S.pile.length + ')') + '</button>'
          : '') +
        (S.bonus !== null ? '<button class="btn" type="button" data-act="end">End turn</button>' : '') +
        '</div>';
    }
    return html;
  }

  /* ---------------- render ---------------- */
  function render() {
    var scroller = app.querySelector('.hand');
    var scrollLeft = scroller ? scroller.scrollLeft : 0;
    var active = document.activeElement;
    var keepId = active && active.id && active.tagName === 'INPUT' && active.type === 'text' ? active.id : null;
    var selStart = keepId ? active.selectionStart : 0;

    leaveBtn.hidden = !S;
    leaveBtn.textContent = confirmLeave ? 'Tap again to leave' : 'Leave';
    roomTag.textContent = S ? 'Room ' + S.code : '';

    if (!S) app.innerHTML = joinHtml();
    else if (S.phase === 'lobby') app.innerHTML = lobbyHtml();
    else app.innerHTML = gameHtml();

    var h = app.querySelector('.hand');
    if (h && scrollLeft) h.scrollLeft = scrollLeft;
    if (keepId) {
      var el = document.getElementById(keepId);
      if (el) { el.focus(); try { el.setSelectionRange(selStart, selStart); } catch (e) { /* ignore */ } }
    }
  }

  /* ---------------- input ---------------- */
  function sendSettings(patch) {
    if (!S || !S.youHost) return;
    var st = S.settings;
    var m = { t: 'settings', difficulty: st.difficulty, inv3: st.inv3, seven: st.seven, bots: st.bots };
    for (var k in patch) m[k] = patch[k];
    send(m);
  }

  function onCard(id) {
    if (!S) return;
    if (S.phase === 'swap') {
      var at = sel.indexOf(id);
      if (at >= 0) sel.splice(at, 1); else if (sel.length < 3) sel.push(id);
      render();
      return;
    }
    if (S.phase !== 'play' || S.cur !== S.you) return;
    var c = findCard(id);
    if (!c || !isLegal(c.r)) return;
    var at2 = sel.indexOf(id);
    if (at2 >= 0) sel.splice(at2, 1);
    else {
      var first = sel.length ? findCard(sel[0]) : null;
      if (first && first.r === c.r) sel.push(id); else sel = [id];
    }
    render();
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act]');
    if (!t || t.disabled) return;
    var a = t.getAttribute('data-act');
    if (a !== 'pickup') confirmPick = false;
    if (a !== 'leave' && confirmLeave) { confirmLeave = false; leaveBtn.textContent = 'Leave'; }

    if (a === 'create') return startJoin(null);
    if (a === 'join') {
      var code = (t.getAttribute('data-code') || codeVal || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (code.length !== 4) { errorMsg = 'Room codes have 4 letters.'; render(); return; }
      return startJoin(code);
    }
    if (a === 'newroom') { inviteCode = ''; errorMsg = ''; try { history.replaceState(null, '', location.pathname); } catch (x) { /* ignore */ } return render(); }
    if (a === 'leave') {
      if (!confirmLeave) { confirmLeave = true; render(); return; }
      send({ t: 'leave' });
      inviteCode = '';
      return stopSession('');
    }
    if (!S) return;
    if (a === 'copy') {
      var url = inviteUrl();
      var done = function () { copied = true; render(); setTimeout(function () { copied = false; render(); }, 2000); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { var i = document.getElementById('invite'); if (i) { i.focus(); i.select(); } });
      else { var i2 = document.getElementById('invite'); if (i2) { i2.focus(); i2.select(); } }
      return;
    }
    if (a === 'share') { try { navigator.share({ title: 'Palace', text: 'Join my Palace game', url: inviteUrl() }); } catch (x) { /* ignore */ } return; }
    if (a === 'bots-') return sendSettings({ bots: Math.max(0, S.settings.bots - 1) });
    if (a === 'bots+') return sendSettings({ bots: S.settings.bots + 1 });
    if (a === 'start') return send({ t: 'start' });
    if (a === 'again') return send({ t: 'lobby' });
    if (a === 'card') return onCard(+t.getAttribute('data-id'));
    if (a === 'viewpile') { showPile = !showPile; return render(); }
    if (a === 'lock') { if (sel.length === 3) send({ t: 'swap', ids: sel.slice() }); return; }
    if (a === 'play') { if (S.cur === S.you && sel.length) { send({ t: 'play', ids: sel.slice() }); sel = []; } return; }
    if (a === 'end') { send({ t: 'end' }); sel = []; return; }
    if (a === 'down') { send({ t: 'down', idx: +t.getAttribute('data-idx') }); return; }
    if (a === 'pickup') {
      if (S.cur !== S.you) return;
      var forced = !S.legal || S.legal.length === 0;
      if (!forced && !confirmPick) { confirmPick = true; render(); return; }
      confirmPick = false; sel = [];
      send({ t: 'pickup' });
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!S || !S.youHost) return;
    if (t.name === 'diff') sendSettings({ difficulty: t.value });
    else if (t.id === 'inv3') sendSettings({ inv3: t.checked });
    else if (t.id === 'sev') sendSettings({ seven: t.checked });
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'name') nameVal = t.value;
    else if (t.id === 'code') { codeVal = t.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); t.value = codeVal; }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || S || connecting) return;
    var t = e.target;
    if (t.id === 'name' || t.id === 'code') {
      e.preventDefault();
      if (inviteCode) startJoin(inviteCode);
      else if (codeVal.length === 4) startJoin(codeVal);
      else if (t.id === 'name') startJoin(null);
    }
  });

  // phones put tabs to sleep: reconnect as soon as the page is visible again
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && wantOpen && (!ws || ws.readyState > 1)) { attempts = 0; openSocket(); }
  });
  window.addEventListener('online', function () {
    if (wantOpen && (!ws || ws.readyState > 1)) { attempts = 0; openSocket(); }
  });

  /* ---------------- background music ---------------- */
  var M = window.PalaceMusic.player();
  var wantMusic = true, touched = false;
  try { wantMusic = localStorage.getItem('palace-music') !== '0'; } catch (e) { /* ignore */ }
  function paintMusic() {
    musicBtn.textContent = wantMusic ? 'Music on' : 'Music off';
    musicBtn.setAttribute('aria-pressed', String(wantMusic));
  }
  function syncMusic() { if (wantMusic && touched && !document.hidden) M.start(); else M.stop(); }
  if (M.supported) {
    musicBtn.hidden = false;
    paintMusic();
    musicBtn.addEventListener('click', function () {
      touched = true; wantMusic = !wantMusic;
      lset('palace-music', wantMusic ? '1' : '0');
      paintMusic(); syncMusic();
    });
    var firstGesture = function (e) {
      if (e.target === musicBtn) return;
      touched = true; syncMusic();
      document.removeEventListener('click', firstGesture, true);
      document.removeEventListener('keydown', firstGesture, true);
    };
    document.addEventListener('click', firstGesture, true);
    document.addEventListener('keydown', firstGesture, true);
    document.addEventListener('visibilitychange', syncMusic);
  }

  /* ---------------- start up ---------------- */
  var q = (location.search.match(/[?&]room=([A-Za-z]{4})(?:&|$)/) || [])[1];
  var saved = sget('palace-room');
  if (q) q = q.toUpperCase();
  if (saved && nameVal && (!q || q === saved)) {
    startJoin(saved);                    // page was reloaded mid-game: go straight back to the table
  } else {
    if (q) inviteCode = q;
    render();
  }
})();
