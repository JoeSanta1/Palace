/* Palace background music: a generated lo-fi loop (soft keys, dusty drums, a sparse melody).
   Nothing is downloaded. Every note is synthesised with the Web Audio API.
   create(ctx, out, rng) builds the band; player() wraps it with start/stop for the page. */
(function (root) {
  'use strict';

  var BPM = 76;
  var BEAT = 60 / BPM, EIGHTH = BEAT / 2, BAR = BEAT * 4;
  var SWING = 0.16; // off-beat eighths land a little late

  function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  // bass note, then the chord voicing sitting above it (MIDI numbers)
  var CH = {
    Fmaj9: { bass: 41, notes: [57, 60, 64, 67] },
    Em9:   { bass: 40, notes: [55, 59, 62, 66] },
    Dm9:   { bass: 38, notes: [53, 57, 60, 64] },
    Cmaj9: { bass: 36, notes: [55, 59, 62, 64] },
    Am9:   { bass: 45, notes: [55, 59, 60, 64] },
    G13:   { bass: 43, notes: [53, 57, 59, 64] }
  };
  var PROGS = [
    ['Fmaj9', 'Em9', 'Dm9', 'Cmaj9'],
    ['Am9', 'Dm9', 'G13', 'Cmaj9'],
    ['Dm9', 'G13', 'Cmaj9', 'Am9'],
    ['Cmaj9', 'Am9', 'Dm9', 'G13']
  ];
  var PENTA = [0, 2, 4, 7, 9]; // C major pentatonic fits every chord above
  var MEL = [];
  for (var m = 67; m <= 86; m++) if (PENTA.indexOf(m % 12) >= 0) MEL.push(m);

  function create(ctx, out, rng) {
    rng = rng || Math.random;
    function R(a, b) { return a + rng() * (b - a); }

    /* ---------- signal chain ---------- */
    var master = ctx.createGain(); master.gain.value = 0.9;
    var warm = ctx.createBiquadFilter(); warm.type = 'lowpass'; warm.frequency.value = 6200; warm.Q.value = 0.4;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 20; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25;
    master.connect(warm); warm.connect(comp); comp.connect(out);

    // reverb from a generated impulse response
    var irLen = Math.floor(ctx.sampleRate * 2.4);
    var ir = ctx.createBuffer(2, irLen, ctx.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var d = ir.getChannelData(ch);
      for (var i = 0; i < irLen; i++) d[i] = (rng() * 2 - 1) * Math.pow(1 - i / irLen, 2.6);
    }
    var verb = ctx.createConvolver(); verb.buffer = ir;
    var verbIn = ctx.createGain(); verbIn.gain.value = 1;
    var verbOut = ctx.createGain(); verbOut.gain.value = 0.2;
    verbIn.connect(verb); verb.connect(verbOut); verbOut.connect(master);

    // melody gets a soft dotted-eighth echo
    var melBus = ctx.createGain(); melBus.gain.value = 1;
    var echo = ctx.createDelay(2); echo.delayTime.value = BEAT * 0.75;
    var echoFb = ctx.createGain(); echoFb.gain.value = 0.36;
    var echoTone = ctx.createBiquadFilter(); echoTone.type = 'lowpass'; echoTone.frequency.value = 2200;
    var echoOut = ctx.createGain(); echoOut.gain.value = 0.38;
    melBus.connect(master); melBus.connect(verbIn);
    melBus.connect(echo); echo.connect(echoTone); echoTone.connect(echoFb); echoFb.connect(echo);
    echoTone.connect(echoOut); echoOut.connect(master); echoOut.connect(verbIn);

    var keysBus = ctx.createGain(); keysBus.gain.value = 1;
    keysBus.connect(master);
    var keysSend = ctx.createGain(); keysSend.gain.value = 0.55; keysBus.connect(keysSend); keysSend.connect(verbIn);

    var bassBus = ctx.createGain(); bassBus.gain.value = 1; bassBus.connect(master);

    var drumTone = ctx.createBiquadFilter(); drumTone.type = 'lowpass'; drumTone.frequency.value = 4200;
    var drumBus = ctx.createGain(); drumBus.gain.value = 1;
    drumBus.connect(drumTone); drumTone.connect(master);
    var drumSend = ctx.createGain(); drumSend.gain.value = 0.18; drumTone.connect(drumSend); drumSend.connect(verbIn);

    /* ---------- noise sources ---------- */
    var noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    var nd = noiseBuf.getChannelData(0);
    for (var n = 0; n < nd.length; n++) nd[n] = rng() * 2 - 1;

    var crackleLen = ctx.sampleRate * 5;
    var crackleBuf = ctx.createBuffer(1, crackleLen, ctx.sampleRate);
    var cd = crackleBuf.getChannelData(0);
    for (var k = 0; k < crackleLen; k++) cd[k] = (rng() * 2 - 1) * 0.005;
    for (var pops = 0; pops < 22; pops++) {
      var at = Math.floor(rng() * (crackleLen - 80)), amp = R(0.08, 0.3);
      for (var j = 0; j < 60; j++) cd[at + j] += (rng() * 2 - 1) * amp * Math.pow(1 - j / 60, 2);
    }
    var vinyl = null;

    /* ---------- instruments ---------- */
    // parts: [{ type, mult, gain, hold (fraction of duration), detune }]
    function voice(t, dur, freq, peak, attack, cutoff, parts, dest) {
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.Q.value = 0.6;
      lp.frequency.setValueAtTime(cutoff * 1.9, t);
      lp.frequency.exponentialRampToValueAtTime(cutoff, t + 0.35);
      lp.connect(dest);
      parts.forEach(function (p) {
        var o = ctx.createOscillator();
        o.type = p.type; o.frequency.value = freq * p.mult;
        if (p.detune) o.detune.value = p.detune;
        var g = ctx.createGain();
        var end = t + Math.max(0.08, dur * (p.hold || 1));
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak * p.gain, t + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, end);
        o.connect(g); g.connect(lp);
        o.start(t); o.stop(end + 0.05);
      });
    }

    var KEYS = [
      { type: 'triangle', mult: 1, gain: 0.55, detune: -5 },
      { type: 'triangle', mult: 1, gain: 0.55, detune: 5 },
      { type: 'sine', mult: 2.005, gain: 0.16, hold: 0.35 }
    ];
    function chordNote(t, freq, dur, vel) { voice(t, dur, freq, 0.12 * vel, 0.012, 1800, KEYS, keysBus); }

    var BASS = [
      { type: 'sine', mult: 1, gain: 1 },
      { type: 'triangle', mult: 2, gain: 0.5, hold: 0.6 }
    ];
    function bassNote(t, freq, dur, vel) { voice(t, dur, freq, 0.2 * vel, 0.012, 700, BASS, bassBus); }

    var LEAD = [
      { type: 'sine', mult: 1, gain: 1 },
      { type: 'triangle', mult: 2, gain: 0.16, hold: 0.5 }
    ];
    function leadNote(t, freq, dur, vel) { voice(t, dur, freq, 0.1 * vel, 0.015, 3200, LEAD, melBus); }

    function noiseHit(t, dur, peak, filterType, freq, q, dest) {
      var s = ctx.createBufferSource(); s.buffer = noiseBuf;
      var f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.value = freq; f.Q.value = q;
      var g = ctx.createGain();
      g.gain.setValueAtTime(peak, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(dest);
      s.start(t, rng() * 1.5); s.stop(t + dur + 0.02);
    }
    function kick(t, vel) {
      var o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(46, t + 0.14);
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.55 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      o.connect(g); g.connect(drumBus); o.start(t); o.stop(t + 0.45);
    }
    function snare(t, vel) {
      noiseHit(t, 0.17, 0.3 * vel, 'bandpass', 1700, 0.8, drumBus);
      var o = ctx.createOscillator(); o.type = 'triangle';
      o.frequency.setValueAtTime(200, t);
      o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.16 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      o.connect(g); g.connect(drumBus); o.start(t); o.stop(t + 0.12);
    }
    function hat(t, vel) { noiseHit(t, 0.05, 0.09 * vel, 'highpass', 7500, 0.7, drumBus); }

    /* ---------- arrangement ---------- */
    var st = { n: 0, barStart: 0, prog: PROGS[0], lastProg: -1, motifA: [], motifB: [], melodic: false };

    function stepTime(barStart, step) {
      var t = barStart + step * EIGHTH;
      if (step % 2 === 1) t += SWING * EIGHTH;
      return t + (rng() - 0.5) * 0.012;
    }

    function genMotif() {
      var steps = [];
      for (var s = 0; s < 16; s++) {
        var p = s === 0 ? 0.7 : (s % 2 === 0 ? 0.36 : 0.18);
        if (rng() < p) steps.push(s);
      }
      if (steps.length < 3) steps = [0, 6, 10];
      if (steps.length > 7) steps = steps.slice(0, 7);
      var idx = Math.floor(R(6, 11)), moves = [-2, -1, -1, 0, 1, 1, 2, 3];
      var notes = steps.map(function (s) {
        idx = Math.max(0, Math.min(MEL.length - 1, idx + moves[Math.floor(rng() * moves.length)]));
        return { step: s, midi: MEL[idx] };
      });
      notes.forEach(function (nt, i) {
        var next = i < notes.length - 1 ? notes[i + 1].step : 16;
        nt.len = Math.min(next - nt.step, 4);
      });
      return notes;
    }
    function vary(motif) {
      return motif.map(function (nt) {
        var i = MEL.indexOf(nt.midi);
        if (rng() < 0.3) i = Math.max(0, Math.min(MEL.length - 1, i + (rng() < 0.5 ? -1 : 1)));
        return { step: nt.step, midi: MEL[i], len: nt.len };
      });
    }

    function newPhrase() {
      var pick;
      do { pick = Math.floor(rng() * PROGS.length); } while (pick === st.lastProg);
      st.lastProg = pick; st.prog = PROGS[pick];
      st.motifA = genMotif(); st.motifB = vary(st.motifA);
      st.melodic = st.n >= 4 && rng() < 0.8;
    }

    function scheduleBar(b, n) {
      var ci = n % 4;
      if (ci === 0) newPhrase();
      var chord = CH[st.prog[ci]];
      var soft = n === 0 ? 0.6 : 1;

      function strum(c, step, vel, dur) {
        var t = stepTime(b, step);
        c.notes.forEach(function (midi, i) { chordNote(t + i * 0.018 * R(0.6, 1.4), mtof(midi), dur, vel * soft); });
      }
      strum(chord, 0, 1, BAR * 0.95);
      if (rng() < 0.55) strum(chord, 3, 0.55, BEAT * 1.6);
      if (ci < 3 && rng() < 0.3) strum(CH[st.prog[ci + 1]], 7, 0.45, BEAT);

      bassNote(stepTime(b, 0), mtof(chord.bass), BEAT * 1.8, soft);
      if (rng() < 0.4) bassNote(stepTime(b, 4), mtof(chord.bass), BEAT * 1.2, 0.7);
      if (rng() < 0.2) bassNote(stepTime(b, 7), mtof(chord.bass + 7), BEAT * 0.9, 0.55);

      if (n >= 2) { // drums come in after two bars
        kick(stepTime(b, 0), 1);
        if (rng() < 0.6) kick(stepTime(b, 3), 0.8);
        if (rng() < 0.35) kick(stepTime(b, 5), 0.7);
        snare(stepTime(b, 2), R(0.75, 1));
        snare(stepTime(b, 6), R(0.75, 1));
        if (rng() < 0.15) snare(stepTime(b, 7), 0.25);
        for (var s = 0; s < 8; s++) {
          if (rng() < 0.12) continue;
          hat(stepTime(b, s), (s % 2 ? 0.85 : 0.5) * R(0.7, 1));
        }
      }

      if (st.melodic) {
        var motif = ci < 2 ? st.motifA : st.motifB, off = (ci % 2) * 8;
        motif.forEach(function (nt) {
          if (nt.step < off || nt.step >= off + 8) return;
          leadNote(stepTime(b, nt.step - off), mtof(nt.midi), nt.len * EIGHTH + 0.9, R(0.75, 1));
        });
      }
    }

    return {
      begin: function (t0) {
        st.n = 0; st.barStart = t0; st.lastProg = -1;
        vinyl = ctx.createBufferSource(); vinyl.buffer = crackleBuf; vinyl.loop = true;
        var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
        var vg = ctx.createGain(); vg.gain.value = 0.7;
        vinyl.connect(hp); hp.connect(vg); vg.connect(master);
        vinyl.start(t0);
      },
      // schedule every bar that starts before `until` (seconds on the context clock)
      fill: function (until) {
        while (st.barStart < until) {
          scheduleBar(st.barStart, st.n);
          st.barStart += BAR; st.n++;
        }
      },
      stop: function () { if (vinyl) { try { vinyl.stop(); } catch (e) { /* already stopped */ } vinyl = null; } }
    };
  }

  /* ---------- page player: one context per play session ---------- */
  function player() {
    var AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    var ctx = null, vol = null, band = null, timer = null;
    var VOLUME = 0.6;

    function playing() { return !!ctx; }

    function start() {
      if (!AC || ctx) return !!ctx;
      try {
        ctx = new AC();
        vol = ctx.createGain();
        vol.gain.setValueAtTime(0, ctx.currentTime);
        vol.gain.linearRampToValueAtTime(VOLUME, ctx.currentTime + 3); // slow fade-in
        vol.connect(ctx.destination);
        band = create(ctx, vol);
        band.begin(ctx.currentTime + 0.2);
        band.fill(ctx.currentTime + 6);
        var c = ctx;
        timer = setInterval(function () { band.fill(c.currentTime + 6); }, 1000);
        if (ctx.state === 'suspended') ctx.resume().catch(function () {});
        return true;
      } catch (e) {
        ctx = null; return false;
      }
    }

    function stop() {
      if (!ctx) return;
      var c = ctx, v = vol, b = band;
      clearInterval(timer); timer = null;
      ctx = null; vol = null; band = null;
      try {
        v.gain.cancelScheduledValues(c.currentTime);
        v.gain.setValueAtTime(v.gain.value, c.currentTime);
        v.gain.linearRampToValueAtTime(0, c.currentTime + 0.4);
      } catch (e) { /* ignore */ }
      setTimeout(function () { b.stop(); c.close().catch(function () {}); }, 500);
    }

    return { start: start, stop: stop, playing: playing, supported: !!AC };
  }

  var api = { create: create, player: player, BPM: BPM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PalaceMusic = api;
})(typeof window !== 'undefined' ? window : this);
