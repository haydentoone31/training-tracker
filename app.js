/* Training Tracker front end. No data lives in this file or this repository.
   Every read and write goes to the private backend, which checks the PIN first. */
(function () {
  'use strict';

  var API = 'https://script.google.com/macros/s/AKfycbzvC5beIoMtOXww6FqY7Iv_WyoV9CyaiEjzjLoFMp1Vo5wxHPWREfQqQIU5wjt5A2wA/exec';
  var VERSION = '21'; // keep in step with version.txt and the ?v= numbers in index.html
  var LS = { token: 'tt_token', role: 'tt_role', queue: 'tt_queue', weeks: 'tt_weeks', snooze: 'tt_snooze', vapid: 'tt_vapid', pushSaved: 'tt_push_saved', banner: 'tt_alert_banner' };

  var S = {
    token: store(LS.token), role: store(LS.role), tab: 'today', date: null, week: null,
    progress: null, notes: null, queue: readJson(LS.queue, []), open: {}, busy: false, offline: false, flushing: false
  };

  var SLOTS = [['breakfast', 'Breakfast'], ['morning', 'Mid-morning'], ['lunch', 'Lunch'],
    ['after_school', 'After school'], ['dinner', 'Dinner'], ['evening', 'Evening']];
  var LIFTS = [['bench', 'Bench press'], ['squat', 'Back squat'], ['hex_bar', 'Hex bar deadlift'], ['hang_clean', 'Hang clean']];
  var TEST_NAMES = { bench: 'Bench press', squat: 'Back squat', hex_bar: 'Hex bar deadlift', hang_clean: 'Hang clean',
    ten_yd: '10-yard split', pro_agility: 'Pro agility', l_drill: 'L-drill', broad_jump: 'Broad jump', vertical: 'Vertical jump',
    med_ball_throw: 'Med-ball throw', pull_ups: 'Pull-ups' };
  var LOADED = ['strength', 'power', 'accessory'];
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var $main = document.getElementById('main');
  var $tabs = document.getElementById('tabs');
  var $top = document.getElementById('top');
  var $dlg = document.getElementById('dlg');
  var $toast = document.getElementById('toast');
  var $sync = document.getElementById('sync');

  /* ---------- small helpers ---------- */
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) { /* storage can be blocked; the app still works online */ }
    return v;
  }
  function readJson(k, d) { try { var v = JSON.parse(store(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function utc(d) { var p = d.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function iso(dt) { return dt.toISOString().slice(0, 10); }
  function addDays(d, n) { var x = utc(d); x.setUTCDate(x.getUTCDate() + n); return iso(x); }
  function monday(d) { var w = utc(d).getUTCDay(); return addDays(d, w === 0 ? -6 : 1 - w); }
  function longDate(d) { var x = utc(d); return WEEKDAYS[x.getUTCDay()] + ', ' + MONTHS[x.getUTCMonth()] + ' ' + x.getUTCDate(); }
  function shortDate(d) { var x = utc(d); return MONTHS[x.getUTCMonth()] + ' ' + x.getUTCDate(); }
  function localToday() { var n = new Date(); return n.getFullYear() + '-' + ('0' + (n.getMonth() + 1)).slice(-2) + '-' + ('0' + n.getDate()).slice(-2); }
  function num(v) { if (v === '' || v === null || v === undefined) return undefined; var n = Number(v); return isFinite(n) ? n : undefined; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function isCoach() { return S.role === 'coach'; }
  function toast(msg) {
    $toast.textContent = msg; $toast.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(function () { $toast.classList.remove('show'); }, 4200);
  }

  /* ---------- backend ---------- */
  function api(action, body) {
    var payload = Object.assign({ action: action, token: S.token }, body || {});
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' })
      .then(function (r) { return r.json(); }, function () { var e = new Error('No connection.'); e.code = 'NET'; throw e; })
      .then(function (j) {
        if (j && j.ok) return j.data;
        var err = (j && j.error) || {};
        var e = new Error(err.message || 'Something went wrong. Try again.'); e.code = err.code || 'SERVER'; e.info = err; throw e;
      });
  }
  function fail(e) {
    if (e.code === 'AUTH_REQUIRED') { signOut(true); toast(e.message); return; }
    toast(e.code === 'NET' ? 'No connection. Try again when you are back online.' : e.message);
  }

  /* ---------- offline queue ---------- */
  function opKey(o) {
    return [o.action === 'deleteSet' ? 'logSet' : o.action, o.date, o.session, o.exercise, o.set_no, o.slot, o.action === 'addNote' ? o.id : ''].join('|');
  }
  function saveQueue() { store(LS.queue, JSON.stringify(S.queue)); paintSync(); }
  function send(op) {
    op.id = uid();
    if (!op.ts) op.ts = new Date().toISOString();
    var k = opKey(op);
    S.queue = S.queue.filter(function (q) { return opKey(q) !== k; });
    S.queue.push(op);
    saveQueue();
    applyLocal(op);
    render();
    flush();
  }
  function flush() {
    if (S.flushing || !S.queue.length || !S.token) return;
    S.flushing = true;
    var batch = S.queue.slice(0, 50);
    api('batch', { ops: batch }).then(function (data) {
      var bad = [];
      (data.results || []).forEach(function (r) {
        S.queue = S.queue.filter(function (q) { return q.id !== r.id; });
        if (!r.ok) bad.push(r.error && r.error.message);
      });
      S.offline = false;
      saveQueue();
      if (bad.length) { toast(bad[0]); loadWeek(S.date, true); }
    }).catch(function (e) {
      if (e.code === 'NET') { S.offline = true; paintSync(); }
      else if (e.code === 'AUTH_REQUIRED') { signOut(true); toast('Sign in again. Your unsent entries are kept on this device.'); }
      else toast(e.message);
    }).then(function () {
      S.flushing = false;
      if (S.queue.length && !S.offline) flush();
    });
  }
  function paintSync() {
    var n = S.queue.length;
    $sync.hidden = !n;
    $sync.textContent = n ? (n + ' waiting to send') : '';
  }

  /* Shows a queued entry on screen right away, before the backend confirms it. */
  function upsertRow(list, keys, rec, merge) {
    for (var i = 0; i < list.length; i++) {
      var hit = keys.every(function (k) { return String(list[i][k]).toLowerCase() === String(rec[k]).toLowerCase(); });
      if (hit) { list[i] = merge ? Object.assign({}, list[i], rec) : Object.assign({}, rec); return; }
    }
    list.push(Object.assign({}, rec));
  }
  function applyLocal(op) {
    var w = S.week;
    if (op.action === 'addNote') { if (S.notes) S.notes.unshift({ timestamp: op.ts, author_role: S.role, text: op.text, pending: true }); return; }
    if (!w || !op.date || op.date < w.week.start || op.date > w.week.end) return;
    var same = function (keys) { return function (r) { return keys.every(function (k) { return String(r[k]).toLowerCase() === String(op[k]).toLowerCase(); }); }; };
    if (op.action === 'logSet') upsertRow(w.log, ['date', 'session', 'exercise', 'set_no'], { date: op.date, session: op.session, exercise: op.exercise, set_no: op.set_no, weight_lb: op.weight_lb === undefined ? null : op.weight_lb, reps: op.reps, rpe: op.rpe === undefined ? null : op.rpe });
    else if (op.action === 'deleteSet') w.log = w.log.filter(function (r) { return !same(['date', 'session', 'exercise', 'set_no'])(r); });
    else if (op.action === 'logSession') upsertRow(w.sessions, ['date', 'session'], { date: op.date, session: op.session, duration_min: op.duration_min, rpe_0to10: op.rpe_0to10 });
    else if (op.action === 'logSchool') upsertRow(w.school, ['date'], { date: op.date, type: op.type, heavy_lifts: op.heavy_lifts, main_lifts: op.main_lifts || null, duration_min: op.duration_min, rpe_0to10: op.rpe_0to10, notes: op.notes || null });
    else if (op.action === 'logReadiness') {
      var r = Object.assign({}, op); delete r.action; delete r.id; delete r.ts;
      var wl = whoopSleep(rowFor(w.whoop, op.date));
      if (wl) { r.bedtime = wl.sleep_start; r.wake_time = wl.sleep_end; r.sleep_h = wl.sleep_h; }
      else if (op.bedtime && op.wake_time) r.sleep_h = sleepHours(op.bedtime, op.wake_time);
      upsertRow(w.readiness, ['date'], r, true);
    } else if (op.action === 'logMeal') {
      if (op.status) upsertRow(w.meals, ['date', 'slot'], { date: op.date, slot: op.slot, status: op.status });
      else w.meals = w.meals.filter(function (m) { return !same(['date', 'slot'])(m); });
    }
  }
  function sleepHours(bed, wake) {
    var m = function (t) { var p = t.split(':'); return +p[0] * 60 + +p[1]; };
    var d = m(wake) - m(bed); if (d <= 0) d += 1440; return Math.round(d / 60 * 100) / 100;
  }

  /* ---------- loading ---------- */
  function cacheWeek(data) {
    var all = readJson(LS.weeks, {});
    all[data.week.start] = data;
    var keys = Object.keys(all).sort();
    while (keys.length > 4) delete all[keys.shift()];
    store(LS.weeks, JSON.stringify(all));
  }
  function loadWeek(date, quiet) {
    if (!quiet) { S.busy = true; render(); }
    return api('week', date ? { date: date } : {}).then(function (data) {
      S.week = data; S.role = data.role; store(LS.role, data.role); S.offline = false;
      S.loadedAt = Date.now();
      if (!S.date || S.date < data.week.start || S.date > data.week.end) S.date = date || data.today;
      cacheWeek(data);
      S.queue.forEach(applyLocal);
    }).catch(function (e) {
      if (e.code === 'NET') {
        var want = monday(date || S.date || localToday());
        var cached = readJson(LS.weeks, {})[want];
        S.offline = true;
        if (cached) { S.week = cached; S.date = date || S.date || localToday(); S.queue.forEach(applyLocal); toast('Offline. Showing the last saved copy of this week.'); }
        else toast('No connection, and this week is not saved on this device yet.');
      } else fail(e);
    }).then(function () { S.busy = false; render(); flush(); prefetchKey(); resavePush(); maybePrompt(); });
  }

  /* ---------- sign in and out ---------- */
  function signOut(keepQueue) {
    S.token = null; store(LS.token, null); store(LS.weeks, null);
    S.week = null; S.progress = null; S.notes = null;
    if (!keepQueue) { S.queue = []; saveQueue(); }
    render();
  }
  function viewPin(msg) {
    // The shapes behind the blur are placeholders. No plan or log data is loaded before sign-in.
    var ghost = '<div class="ghost" aria-hidden="true"><div class="g-strip"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
      '<div class="g-card"><b></b><span></span><em></em></div><div class="g-card"><b></b><span></span><em></em></div>' +
      '<div class="g-card tall"><b></b><span></span><em></em></div><div class="g-card"><b></b><span></span><em></em></div><div class="g-card"><b></b><span></span><em></em></div></div>';
    return ghost + '<div class="pin"><form class="pin-box" data-form="login" autocomplete="off">' +
      '<h1>Please enter your PIN.</h1>' +
      '<label class="sr" for="pin">PIN</label>' +
      '<input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" minlength="4" maxlength="12" required aria-describedby="pinMsg" autofocus>' +
      '<p id="pinMsg" class="note stop"' + (msg ? '' : ' hidden') + '>' + esc(msg || '') + '</p>' +
      '<button class="btn primary block" type="submit">Sign in</button></form></div>';
  }

  /* ---------- today ---------- */
  function dayInfo(d) { return (S.week.days || []).filter(function (x) { return x.date === d; })[0] || { date: d, day: null }; }
  function isADay(d) { var k = dayInfo(d).day; return k === 'A' || k === 'A/B'; }
  function dayLabel(k) {
    if (k === 'A' || k === 'B' || k === 'A/B') return k + ' day';
    if (k === 'no_school') return 'No school';
    if (k === 'weekend') return 'Weekend';
    return '';
  }
  function dayNote(n) { return n && !/^(a|b|a\/b) day$/i.test(String(n).trim()) ? n : ''; }
  function rowFor(list, d) { return (list || []).filter(function (r) { return r.date === d; })[0] || null; }

  function advice(d) {
    var out = [];
    var rd = rowFor(S.week.readiness, d), sc = rowFor(S.week.school, d);
    var pain = rd && rd.pain === 'yes';
    var shortSleep = rd && typeof rd.sleep_h === 'number' && rd.sleep_h < 6;
    if (pain) out.push(['stop', 'Pain reported' + (rd.pain_area ? ' (' + rd.pain_area.replace('-', ' and ') + ')' : '') + '. No loaded work through pain. Tell your coach before training.']);
    if (shortSleep) out.push(['warn', 'Under 6 hours of sleep. Intensity comes down today.']);
    if (isADay(d)) {
      if (!sc) { if (d <= S.week.today) out.push(['warn', 'Log class effort after football class. It sets tonight\'s session.']); }
      else {
        var rpe = Number(sc.rpe_0to10) || 0;
        /* Class rating sets the tier: 0-4 as planned, 5-6 moderate, 7-8 hard, 9-10 recovery.
           Short sleep, or low WHOOP Recovery with soreness 4-5, drops one tier (never two). Pain means recovery. */
        var tier = rpe >= 9 ? 3 : rpe >= 7 ? 2 : rpe >= 5 ? 1 : 0;
        var whoopLow = rd && typeof rd.whoop_recovery_pct === 'number' && rd.whoop_recovery_pct < 34 && rd.soreness_1to5 >= 4;
        if (shortSleep || whoopLow) tier = Math.min(3, tier + 1);
        if (pain) tier = 3;
        var ran = sc.type === 'conditioning' || sc.type === 'field';
        out.push(tier === 3 ? ['stop', 'Recovery session tonight: 20-30 minutes of mobility, light rope, core and grip. No heavy lifting. The planned session moves to the next day without class.']
          : tier === 2 ? ['warn', 'Class was hard. Explosion lifts at technique weight, the main lift for 2-3 sets at the planned weight, and 2 sets on accessories. Your coach will swap anything that repeats what class trained.']
          : tier === 1 ? ['warn', 'Class was moderate. Main lifts as planned; drop one set from each accessory.' + (ran ? ' Skip the finisher.' : '')]
          : ['ok', 'Class was light. Run the full session as planned.']);
      }
    }
    return out.length ? '<div class="advice">' + out.map(function (n) { return '<p class="note ' + n[0] + '">' + esc(n[1]) + '</p>'; }).join('') + '</div>' : '';
  }

  function strip() {
    var has = {};
    S.week.plan.forEach(function (p) { has[p.date] = true; });
    return '<div class="strip">' + S.week.days.map(function (d) {
      var x = utc(d.date);
      return '<button type="button" data-act="pick" data-date="' + d.date + '" aria-pressed="' + (d.date === S.date) + '" aria-label="' + esc(longDate(d.date)) + (has[d.date] ? ', session planned' : '') + '">' +
        '<span class="w">' + WEEKDAYS[x.getUTCDay()] + '</span><span class="d">' + x.getUTCDate() + '</span><span class="dot' + (has[d.date] ? '' : ' none') + '"></span></button>';
    }).join('') + '</div>';
  }

  /* "3" -> "3 reps", "5/side" -> "5 reps each side", "20 s" or "10 yd" stay as written. */
  function repWords(reps) {
    var r = String(reps === null || reps === undefined ? '' : reps).trim();
    var m = /^(\d+(?:-\d+)?)(\/side)?$/.exec(r);
    if (!m) return r.replace(/\s*\/\s*side$/i, ' each side');
    return m[1] + (m[1] === '1' ? ' rep' : ' reps') + (m[2] ? ' each side' : '');
  }
  function rest(sec) {
    sec = Number(sec) || 0;
    if (!sec) return '';
    return sec >= 60 ? (Math.round(sec / 6) / 10) + ' min' : sec + ' seconds';
  }
  function rx(p) {
    var n = Number(p.sets) || 0, r = repWords(p.reps);
    var at = p.load_lb ? ' <span>at</span> <b>' + esc(p.load_lb) + ' lb</b>' : '';
    if (n && r) return '<b>' + n + '</b> ' + (n === 1 ? 'set' : 'sets') + ' <span>of</span> <b>' + esc(r) + '</b>' + at;
    if (r) return '<b>' + esc(r) + '</b>';
    if (n) return '<b>' + n + '</b> ' + (n === 1 ? 'set' : 'sets');
    return '';
  }
  function exercise(p, letter, shown, inRound) {
    var key = p.date + '|' + p.session + '|' + p.exercise;
    var sets = Math.max(1, Number(p.sets) || 1);
    var logs = S.week.log.filter(function (l) { return l.date === p.date && l.session === p.session && String(l.exercise).toLowerCase() === String(p.exercise).toLowerCase(); });
    var bySet = {}; logs.forEach(function (l) { bySet[l.set_no] = l; });
    var done = 0; for (var i = 1; i <= sets; i++) if (bySet[i]) done++;
    var loaded = LOADED.indexOf(p.category) >= 0 || p.load_lb;
    var parts = (p.notes || '').split('|');
    var meta = [p.category, p.pct_e1rm ? p.pct_e1rm + '% of max' : '', p.rest_sec && !inRound ? 'rest ' + (p.rest_sec >= 60 ? (Math.round(p.rest_sec / 6) / 10) + ' min' : p.rest_sec + ' s') : '']
      .filter(Boolean).join(', ');
    var plates = ''; for (i = 1; i <= sets; i++) plates += '<i class="' + (bySet[i] ? 'on' : '') + '"></i>';
    var body = '';
    if (parts[0] && parts[0].trim()) body += '<p class="cue"><strong>Cue:</strong> ' + esc(parts[0].trim()) + '</p>';
    if (parts[1] && parts[1].trim()) body += '<p class="muted small" style="margin-top:4px">Why: ' + esc(parts.slice(1).join('|').trim()) + '</p>';
    var countable = /^\d+(-\d+)?(\/side)?$/.test(String(p.reps === null || p.reps === undefined ? '' : p.reps).trim());
    var repGuess = parseInt(p.reps, 10); if (!isFinite(repGuess)) repGuess = '';
    var locked = !isCoach() && p.date > S.week.today;
    var lastW = p.load_lb || '';
    for (i = 1; i <= sets; i++) {
      var l = bySet[i];
      if (l) {
        if (l.weight_lb) lastW = l.weight_lb;
        body += '<div class="logged"><span>Set ' + i + ': ' + (!countable ? 'done' : (l.weight_lb ? esc(l.weight_lb) + ' lb × ' + esc(l.reps) : esc(l.reps) + ' reps')) + (l.rpe ? ', effort ' + esc(l.rpe) : '') + '</span>' +
          '<button class="btn quiet" type="button" data-act="undoSet" data-k="' + esc(key) + '" data-set="' + i + '">Remove</button></div>';
      } else if (locked) {
        body += '<p class="muted small" style="margin-top:12px">Logging opens on the day.</p>';
        break;
      } else if (!countable) {
        body += '<form class="setrow" data-form="set" data-k="' + esc(key) + '" data-set="' + i + '"><input type="hidden" name="reps" value="1">' +
          '<button class="btn primary" type="submit">Mark ' + (sets > 1 ? 'set ' + i + ' ' : '') + 'done</button></form>';
        break;
      } else {
        var id = 'f' + Math.abs(hash(key + i));
        body += '<form class="setrow" data-form="set" data-k="' + esc(key) + '" data-set="' + i + '">' +
          (loaded ? '<div><label for="' + id + 'w">Set ' + i + ' weight</label><input id="' + id + 'w" name="weight_lb" type="number" inputmode="decimal" step="0.5" min="0" max="1500" value="' + esc(lastW) + '"></div>' : '') +
          '<div><label for="' + id + 'r">' + (loaded ? 'Reps' : 'Set ' + i + ' reps') + '</label><input id="' + id + 'r" name="reps" type="number" inputmode="numeric" step="1" min="0" max="100" required value="' + esc(repGuess) + '"></div>' +
          '<div><label for="' + id + 'e">Effort 1-10</label><input id="' + id + 'e" name="rpe" type="number" inputmode="decimal" step="0.5" min="1" max="10"></div>' +
          '<button class="btn primary" type="submit">Log set ' + i + '</button></form>';
        break; // one open set at a time keeps the card short
      }
    }
    if (done >= sets) body += '<p class="note ok" style="margin-top:12px">' + (sets > 1 ? 'All ' + sets + ' sets logged.' : 'Done.') + '</p>';
    if (isCoach()) body += '<div class="row end" style="margin-top:10px"><button class="btn quiet" type="button" data-act="editPlan" data-k="' + esc(key) + '">Edit this row</button></div>';
    return '<details class="ex' + (done >= sets ? ' done' : '') + '" data-k="' + esc(key) + '"' + (S.open[key] ? ' open' : '') + '>' +
      '<summary><span class="ex-name">' + (letter ? '<span class="badge" aria-hidden="true">' + letter + '</span>' : '') + esc(shown || p.exercise) + '</span><span class="ex-rx">' + rx(p) + '</span>' +
      '<span class="ex-meta">' + esc(meta) + '</span><span class="plates" aria-label="' + done + ' of ' + sets + ' sets logged">' + plates + '</span></summary>' +
      '<div class="ex-body">' + body + '</div></details>';
  }
  function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

  var NUM_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  function splitName(name) {
    var m = /^(\d+)([A-Z])\s+(.*)$/.exec(String(name));
    return m ? { n: Number(m[1]), letter: m[2], name: m[3] } : null;
  }
  /* Rows named "1A ...", "1B ..." form circuit one, and so on. Unnumbered warm-up rows form the warm-up. */
  function groupRows(rows) {
    var groups = [];
    rows.forEach(function (p) {
      var sp = splitName(p.exercise);
      var id = sp ? 'c' + sp.n : (p.category === 'warmup' ? 'warm' : 'other');
      var g = groups[groups.length - 1];
      if (!g || g.id !== id) { g = { id: id, n: sp ? sp.n : 0, items: [] }; groups.push(g); }
      g.items.push({ p: p, letter: sp ? sp.letter : '', name: sp ? sp.name : p.exercise });
    });
    return groups;
  }
  function joinNames(list) {
    return list.length < 3 ? list.join(' then ') : list.slice(0, -1).join(', ') + ', then ' + list[list.length - 1];
  }
  function groupHtml(g) {
    var cards = g.items.map(function (it) { return exercise(it.p, it.letter, it.name, g.id !== 'warm' && g.id !== 'other'); }).join('');
    if (g.id === 'warm') return '<div class="grp warm"><h3 class="grp-h">Warm-up</h3><p class="grp-how">Do these in order before circuit one.</p>' + cards + '</div>';
    if (g.id === 'other') return '<div class="grp plain">' + cards + '</div>';
    var counts = g.items.map(function (it) { return Number(it.p.sets) || 1; });
    var rounds = Math.max.apply(null, counts);
    var even = counts.every(function (c) { return c === rounds; });
    var cats = g.items.map(function (it) { return it.p.category; });
    var main = g.items.filter(function (it) { return it.p.pct_e1rm; })[0];
    var title = main ? 'Main lift' : cats.indexOf('footwork') >= 0 || cats.indexOf('jumps') >= 0 ? 'Feet and jumps'
      : cats.indexOf('core') >= 0 ? 'Finisher' : 'Strength';
    var pause = rest(Math.max.apply(null, g.items.map(function (it) { return Number(it.p.rest_sec) || 0; })));
    var single = g.items.length === 1;
    var kind = single ? 'Straight sets' : g.items.length === 2 ? 'Superset' : 'Circuit';
    var word = single ? 'set' : 'round';
    var restLine = '<p class="grp-rest"><span class="badge" aria-hidden="true">&#8635;</span><span>' + (pause ? 'Rest ' + esc(pause) + '.' : 'Short rest.') +
      (single ? '' : ' That is one round.') + '</span></p>';
    var letters = g.items.map(function (it) { return it.letter; });
    var lead = single ? 'Do a set, rest, and repeat.'
      : 'One round is one set of ' + joinNames(letters).replace(/ then /g, ' and ').replace(/, and /, ' and ') + ', back to back with no rest in between.';
    return '<div class="grp circ"><div class="grp-top"><h3 class="grp-h">Circuit ' + (NUM_WORDS[g.n - 1] || g.n) + '</h3><span class="tag">' + title + '</span></div>' +
      '<p class="grp-rounds"><b>' + rounds + '</b> ' + word + 's<span>' + kind + (single ? '' : ' of ' + g.items.length + ' moves') + '</span></p>' +
      '<p class="grp-how">' + lead + '</p>' + cards + restLine +
      '<p class="grp-how">Finish all ' + rounds + ' ' + word + 's before you move on.' + (even ? '' : ' Moves with fewer sets drop out of the last rounds.') + '</p></div>';
  }

  function sessionsFor(d) {
    var names = [], map = {};
    S.week.plan.forEach(function (p) { if (p.date !== d) return; if (!map[p.session]) { map[p.session] = []; names.push(p.session); } map[p.session].push(p); });
    return names.map(function (n) { return { name: n, rows: map[n] }; });
  }
  function wrapUp(d, name) {
    var s = S.week.sessions.filter(function (x) { return x.date === d && x.session === name; })[0];
    if (!isCoach() && d > S.week.today) return '';
    var id = 'w' + Math.abs(hash(d + name));
    return '<form class="card" style="margin-top:10px" data-form="session" data-session="' + esc(name) + '">' +
      '<h3>Finish the session</h3>' + (s ? '<p class="note ok" style="margin-top:8px">Saved: ' + esc(s.duration_min) + ' min, effort ' + esc(s.rpe_0to10) + '.</p>' : '') +
      '<div class="grid2 field"><div><label for="' + id + 'd">Minutes</label><input id="' + id + 'd" name="duration_min" type="number" inputmode="numeric" min="1" max="240" required value="' + esc(s ? s.duration_min : '') + '"></div>' +
      '<div><label for="' + id + 'r">Effort 0-10</label><input id="' + id + 'r" name="rpe_0to10" type="number" inputmode="decimal" step="0.5" min="0" max="10" required value="' + esc(s ? s.rpe_0to10 : '') + '"></div></div>' +
      '<button class="btn block" style="margin-top:12px" type="submit">' + (s ? 'Update session' : 'Save session') + '</button></form>';
  }

  function meals(d) {
    /* Nothing to show until a food plan exists or a meal has been logged that day. */
    if (!(S.week.foodPlan || []).length && !(S.week.meals || []).some(function (m) { return m.date === d; })) return '';
    if (!isCoach() && d > S.week.today) return '';
    var kind = isADay(d) ? 'A' : dayInfo(d).day === 'B' ? 'B' : 'off';
    var dayNo = Math.floor(utc(d).getTime() / 86400000);
    return '<section><h2>Food</h2><div class="card">' + SLOTS.map(function (sl) {
      var plan = S.week.foodPlan.filter(function (f) { return f.slot === sl[0] && (f.day_type === kind || f.day_type === 'any'); })
        .sort(function (a, b) { return (a.day_type === 'any') - (b.day_type === 'any'); })[0];
      var bank = S.week.foodBank.filter(function (f) { return String(f.slots || '').split(',').map(function (x) { return x.trim(); }).indexOf(sl[0]) >= 0; });
      var ideas = [];
      for (var i = 0; i < Math.min(3, bank.length); i++) ideas.push(bank[(dayNo + i) % bank.length]);
      var cur = (S.week.meals.filter(function (m) { return m.date === d && m.slot === sl[0]; })[0] || {}).status;
      return '<div class="meal"><div class="spread"><h3>' + sl[1] + '</h3>' + (plan && plan.time ? '<span class="muted small">' + esc(plan.time) + '</span>' : '') + '</div>' +
        (plan && plan.target ? '<p class="small">' + esc(plan.target) + '</p>' : '') +
        (ideas.length ? '<ul class="ideas">' + ideas.map(function (x) { return '<li>' + esc(x.name) + (x.protein_g ? ' (' + esc(x.protein_g) + ' g protein)' : '') + '</li>'; }).join('') + '</ul>' : '') +
        '<div class="seg" role="group" aria-label="' + sl[1] + '">' + [['ate', 'Ate'], ['light', 'Light'], ['missed', 'Missed']].map(function (o) {
          return '<button type="button" class="' + o[0] + '" data-act="meal" data-slot="' + sl[0] + '" data-status="' + o[0] + '" aria-pressed="' + (cur === o[0]) + '">' + o[1] + '</button>';
        }).join('') + '</div></div>';
    }).join('') + '</div><p class="muted small" style="margin-top:8px">Light means you ate, but short on food or protein. Tap the same button again to clear it.</p></section>';
  }

  function viewToday() {
    var d = S.date, info = dayInfo(d), list = sessionsFor(d);
    var h = strip() + advice(d) + alertBanner();
    var w = whoopFor(d), sl = strainLine(d); if (w || sl) h += '<div class="card slim">' + (w ? whoopLine(w) : '') + sl + '</div>';
    if (!list.length) {
      h += '<section><div class="card"><h3>No session planned</h3><p class="muted" style="margin-top:4px">' +
        (d > S.week.today ? 'Nothing is posted for this day yet.' : 'Rest day, or the plan is not posted yet.') + '</p></div></section>';
    }
    list.forEach(function (s) {
      h += '<section><div class="spread" style="margin-bottom:10px"><h2 style="margin:0">' + esc(s.name) + '</h2><span class="muted small">' + s.rows.length + (s.rows.length === 1 ? ' exercise' : ' exercises') + '</span></div>' +
        groupRows(s.rows).map(groupHtml).join('') + wrapUp(d, s.name) + '</section>';
    });
    h += meals(d);
    setTop(d === S.week.today ? 'Today' : longDate(d), [d === S.week.today ? longDate(d) : '', dayLabel(info.day), dayNote(info.note)].filter(Boolean).join(', '));
    return h;
  }

  /* ---------- week ---------- */
  function viewWeek() {
    var w = S.week;
    setTop('This week', shortDate(w.week.start) + ' to ' + shortDate(w.week.end) + (w.settings.block_name ? ', ' + w.settings.block_name : ''));
    var h = '<div class="row" style="margin-bottom:14px"><button class="btn" type="button" data-act="week" data-date="' + addDays(w.week.start, -7) + '">Earlier week</button>' +
      '<button class="btn" type="button" data-act="week" data-date="' + addDays(w.week.start, 7) + '">Later week</button>' +
      (w.today < w.week.start || w.today > w.week.end ? '<button class="btn quiet" type="button" data-act="week" data-date="' + w.today + '">Back to this week</button>' : '') + '</div>';
    h += w.days.map(function (d) {
      var ss = sessionsFor(d.date), x = utc(d.date);
      var logged = w.log.filter(function (l) { return l.date === d.date; }).length;
      var sub = ss.length ? ss.map(function (s) { return s.name; }).join(', ') : 'No session';
      var k = d.day === 'A' || d.day === 'A/B';
      return '<button type="button" class="daybtn' + (d.date === w.today ? ' today' : '') + '" data-act="pick" data-date="' + d.date + '" data-go="today">' +
        '<span><span class="muted small">' + WEEKDAYS[x.getUTCDay()] + '</span><br><span class="d">' + x.getUTCDate() + '</span></span>' +
        '<span><strong>' + esc(sub) + '</strong><br><span class="muted small">' + (logged ? logged + (logged === 1 ? ' set logged' : ' sets logged') : (ss.length ? 'Nothing logged yet' : (dayNote(d.note) ? esc(dayNote(d.note)) : 'Rest'))) + '</span></span>' +
        (dayLabel(d.day) ? '<span class="tag' + (k ? ' a' : '') + '">' + esc(dayLabel(d.day)) + '</span>' : '<span></span>') + '</button>';
    }).join('');
    return h + weekSessions() + blockSection();
  }

  /* Every session of the week, read from the same plan and log rows as the day view, so a change to a day shows here too. */
  function planText(p) { return rx(p).replace(/<[^>]+>/g, ''); }
  function doneText(p) {
    var sets = Math.max(1, Number(p.sets) || 1);
    var logs = S.week.log.filter(function (l) { return l.date === p.date && l.session === p.session && String(l.exercise).toLowerCase() === String(p.exercise).toLowerCase(); })
      .sort(function (a, b) { return a.set_no - b.set_no; });
    if (!logs.length) return '';
    var lbs = logs.filter(function (l) { return l.weight_lb; }).map(function (l) { return l.weight_lb; });
    return (logs.length >= sets ? 'Done' : logs.length + ' of ' + sets + ' sets logged') + (lbs.length ? ': ' + lbs.join(', ') + ' lb' : '');
  }
  function weekSessions() {
    var out = '';
    S.week.days.forEach(function (d) {
      sessionsFor(d.date).forEach(function (s) {
        var key = 'wk|' + d.date + '|' + s.name;
        out += '<details class="ex" data-k="' + esc(key) + '"' + (S.open[key] ? ' open' : '') + '><summary><strong>' + esc(WEEKDAYS[utc(d.date).getUTCDay()] + ', ' + s.name) + '</strong><span class="muted small">' +
          s.rows.length + (s.rows.length === 1 ? ' exercise' : ' exercises') + '</span></summary><div class="ex-body">' +
          groupRows(s.rows).map(function (g) {
            var head = g.id === 'warm' ? 'Warm-up' : g.id === 'other' ? 'Also' : 'Circuit ' + (NUM_WORDS[g.n - 1] || g.n);
            return '<div class="bx"><p class="muted small">' + esc(head) + '</p>' + g.items.map(function (it) {
              var t = planText(it.p), dn = doneText(it.p);
              return '<p class="wx"><strong>' + esc(it.name) + '</strong>' + (t ? '<br>' + t : '') + (dn ? '<br><span class="wx-d">' + esc(dn) + '</span>' : '') + '</p>';
            }).join('') + '</div>';
          }).join('') + '</div></details>';
      });
    });
    return out ? '<section class="blk"><h2>This week\'s workouts</h2>' + out + '</section>' : '';
  }

  /* The current block: each day's exercises with weeks 1-4, the shown week highlighted. "3 x 8 at 65%" reads as
     3 sets of 8 reps at 65% of max; the Today screen carries the weight in pounds. */
  function blockSection() {
    var w = S.week, st = w.settings || {}, rows = w.block || [];
    if (!st.block_name) return '';
    var wk = 0, total = 4, isDate = /^\d{4}-\d{2}-\d{2}$/;
    if (st.block_start && isDate.test(st.block_start)) {
      var start = mondayOf(st.block_start);
      if (st.block_end && isDate.test(st.block_end)) total = Math.max(1, Math.min(4, Math.ceil(((utc(st.block_end) - utc(start)) / 864e5 + 1) / 7)));
      var n = Math.floor((utc(w.week.start) - utc(start)) / 864e5 / 7) + 1;
      if (n >= 1 && n <= total) wk = n;
    }
    var h = '<section class="blk"><h2>This block</h2><p class="muted">' + esc(st.block_name) +
      (wk ? '. This is week ' + wk + ' of ' + total + (total === 4 ? (wk === 4 ? ', the lighter week.' : '; week 4 is lighter.') : '.') : '.') + '</p>';
    if (!rows.length) return h + '<p class="muted small">The block plan shows here once it is posted.</p></section>';
    h += '<p class="muted small">"3 x 8 at 65%" means 3 sets of 8 reps at 65% of your max. Today\'s plan shows the weight.</p>';
    var days = [], by = {};
    rows.forEach(function (r) { if (!by[r.day]) { by[r.day] = []; days.push(r.day); } by[r.day].push(r); });
    h += days.map(function (d) {
      return '<details class="ex"><summary><strong>' + esc(d) + '</strong><span class="muted small">' + by[d].length + (by[d].length === 1 ? ' exercise' : ' exercises') + '</span></summary><div class="ex-body">' +
        by[d].map(function (r) {
          return '<div class="bx"><p><strong>' + esc(r.exercise) + '</strong>' + (r.slot ? ' <span class="muted small">' + esc(r.slot) + '</span>' : '') + '</p>' +
            (r.notes ? '<p class="muted small">' + esc(r.notes) + '</p>' : '') +
            '<div class="bx-w">' + [r.w1, r.w2, r.w3, r.w4].map(function (c, i) {
              return '<span' + (wk === i + 1 ? ' class="now" aria-current="true"' : '') + '><b>Week ' + (i + 1) + '</b>' + esc(c || '') + '</span>';
            }).join('') + '</div></div>';
        }).join('') + '</div></details>';
    }).join('');
    return h + '</section>';
  }
  function mondayOf(d) { var x = utc(d), k = (x.getUTCDay() + 6) % 7; return addDays(d, -k); }

  /* ---------- check-in ---------- */
  function seg(name, opts, cur, req) {
    return '<div class="seg">' + opts.map(function (o) {
      var v = o[0], lab = o[1];
      return '<label><input type="radio" name="' + name + '" value="' + v + '"' + (String(cur) === String(v) ? ' checked' : '') + (req ? ' required' : '') + '><span>' + lab + '</span></label>';
    }).join('') + '</div>';
  }
  var FIVE = [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']];
  function val(x) { return x === null || x === undefined ? '' : x; }
  function whoopFor(d) { return rowFor(S.week.whoop, d); }
  function clock(t) { if (!t) return ''; var p = String(t).split(':'), h = +p[0]; return (h % 12 || 12) + ':' + p[1] + (h < 12 ? ' AM' : ' PM'); }
  function whoopSleep(w) { return w && w.sleep_h !== null && w.sleep_h !== undefined && w.sleep_start && w.sleep_end ? w : null; }
  function whoopLine(w) {
    if (!w) return '';
    var bits = [];
    if (w.sleep_h !== null && w.sleep_h !== undefined) bits.push(w.sleep_h + ' h sleep');
    if (w.recovery_pct !== null && w.recovery_pct !== undefined) bits.push(w.recovery_pct + '% recovery');
    if (w.hrv_ms !== null && w.hrv_ms !== undefined) bits.push('HRV ' + w.hrv_ms);
    return bits.length ? '<p class="whoop"><strong>WHOOP:</strong> ' + esc(bits.join(', ')) + '</p>' : '';
  }
  function workoutsFor(d) { return (S.week.whoopWorkouts || []).filter(function (x) { return x.date === d; }).sort(function (a, b) { return a.start < b.start ? -1 : 1; }); }
  function workoutText(x) {
    var sport = String(x.sport || 'activity'); sport = sport.charAt(0).toUpperCase() + sport.slice(1);
    return sport + ' ' + clock(x.start) + ', ' + x.minutes + ' min' + (x.strain !== null && x.strain !== undefined ? ', strain ' + x.strain : '') + (x.avg_hr ? ', avg HR ' + x.avg_hr : '');
  }
  /* WHOOP strain is heart-rate load. Lifting is undercounted, so it is labeled that way everywhere it shows. */
  function strainLine(d) {
    var w = whoopFor(d), ws = workoutsFor(d);
    if ((!w || w.day_strain === null || w.day_strain === undefined) && !ws.length) return '';
    return '<p class="small" style="margin-top:4px"><strong>Heart-rate strain:</strong> ' +
      (w && w.day_strain !== null && w.day_strain !== undefined ? 'day ' + esc(w.day_strain) + (ws.length ? '. ' : '') : '') +
      esc(ws.map(workoutText).join('. ')) + '</p><p class="muted small">From heart rate only, so lifting reads low.</p>';
  }
  function classWorkouts(d) { return workoutsFor(d).filter(function (x) { return x.start >= '06:30' && x.start <= '11:00'; }); }
  function breakfastNow(d) { return (S.week.meals.filter(function (m) { return m.date === d && m.slot === 'breakfast'; })[0] || {}).status || ''; }
  /* The morning form. In the pop-up it drops the optional WHOOP and note fields. */
  function readinessForm(d, popup) {
    var r = rowFor(S.week.readiness, d) || {}, w = whoopFor(d);
    var ws = whoopSleep(w);
    var bf = breakfastNow(d);
    var h = '<form class="' + (popup ? 'pop' : 'card') + '" data-form="readiness" data-date="' + d + '">' +
      (popup ? '<h2 id="dlgTitle" tabindex="-1" autofocus>Morning check-in</h2><p class="muted pop-sub">Takes 30 seconds.</p>' : '') +
      (!popup && r.sleep_h ? '<p class="note ' + (r.sleep_h < 6 ? 'stop' : r.sleep_h < (S.week.settings.sleep_target_h || 8) ? 'warn' : 'ok') + '">Saved: ' + esc(r.sleep_h) + ' hours of sleep.</p>' : '') +
      (ws ? '<div class="whoop-box"><p class="whoop"><strong>Sleep from WHOOP:</strong> ' + esc(ws.sleep_h) + ' h, ' + esc(clock(ws.sleep_start)) + ' to ' + esc(clock(ws.sleep_end)) + '</p>' +
          (ws.recovery_pct !== null && ws.recovery_pct !== undefined ? '<p class="small">Recovery ' + esc(ws.recovery_pct) + '%' + (ws.hrv_ms ? ', HRV ' + esc(ws.hrv_ms) : '') + '</p>' : '') + '</div>'
        : '<div class="grid2 field"><div><label for="bed">Lights out</label><input id="bed" name="bedtime" type="time" required value="' + esc(r.bedtime || '') + '"></div>' +
          '<div><label for="wake">Woke up</label><input id="wake" name="wake_time" type="time" required value="' + esc(r.wake_time || '') + '"></div></div>') +
      '<fieldset><legend>Soreness (1 none, 5 very sore)</legend>' + seg('soreness_1to5', FIVE, r.soreness_1to5, true) + '</fieldset>' +
      '<fieldset><legend>Energy (1 flat, 5 great)</legend>' + seg('energy_1to5', FIVE, r.energy_1to5, true) + '</fieldset>' +
      '<fieldset><legend>Any pain today?</legend>' + seg('pain', [['no', 'No'], ['yes', 'Yes']], r.pain, true) + '</fieldset>' +
      '<div class="field"><label for="area">Where is the pain? (only if yes)</label><select id="area" name="pain_area"><option value="">Choose</option>' +
      [['back', 'Back'], ['foot-ankle', 'Foot or ankle'], ['toe', 'Toe'], ['knee', 'Knee'], ['shoulder', 'Shoulder'], ['hamstring', 'Hamstring'], ['other', 'Other']].map(function (o) { return '<option value="' + o[0] + '"' + (r.pain_area === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<fieldset><legend>Ate breakfast?</legend>' + seg('breakfast', [['ate', 'Yes'], ['missed', 'No']], bf === 'light' ? 'ate' : bf, false) + '</fieldset>';
    if (!popup) {
      h += '<div class="field"><label for="rn">Note (optional)</label><input id="rn" name="notes" maxlength="300" value="' + esc(r.notes || '') + '"></div>' +
        '<button class="btn primary block" style="margin-top:14px" type="submit">' + (r.bedtime ? 'Update check-in' : 'Save check-in') + '</button>';
    } else {
      h += '<div class="row end pop-btns"><button class="btn" type="button" data-act="later" data-kind="morning">Later</button><button class="btn primary" type="submit">Save check-in</button></div>';
    }
    return h + '</form>';
  }
  function schoolForm(d, popup) {
    var c = rowFor(S.week.school, d) || {};
    var heavy = String(c.heavy_lifts || '').split(',');
    return '<form class="' + (popup ? 'pop' : 'card') + '" data-form="school" data-date="' + d + '">' +
      (popup ? '<h2 id="dlgTitle" tabindex="-1" autofocus>Football class</h2><p class="muted pop-sub">Rate the whole class. 0 is rest, 10 is the hardest you could go.</p>' : '') +
      (!popup && c.rpe_0to10 !== undefined && c.rpe_0to10 !== null ? '<p class="note ok">Saved: effort ' + esc(c.rpe_0to10) + ', ' + esc(c.duration_min) + ' min.</p>' : '') +
      '<fieldset><legend>What kind of day?</legend>' + seg('type', [['upper', 'Upper'], ['lower', 'Lower'], ['full', 'Full'], ['field', 'Field'], ['conditioning', 'Cond.']], c.type, true) + '</fieldset>' +
      '<fieldset><legend>Heavy lifts in class</legend><div class="seg">' + [['none', 'None'], ['bench', 'Bench'], ['squat', 'Squat'], ['hinge', 'Hinge'], ['clean', 'Clean']].map(function (o) {
        return '<label><input type="checkbox" name="heavy_lifts" value="' + o[0] + '"' + (heavy.indexOf(o[0]) >= 0 ? ' checked' : '') + '><span>' + o[1] + '</span></label>';
      }).join('') + '</div></fieldset>' +
      (popup ? '' : '<div class="field"><label for="ml">Main lifts (optional)</label><input id="ml" name="main_lifts" maxlength="120" value="' + esc(c.main_lifts || '') + '"></div>') +
      '<div class="grid2 field"><div><label for="cd">Minutes</label><input id="cd" name="duration_min" type="number" inputmode="numeric" min="1" max="240" required value="' + esc(c.duration_min || '') + '"></div>' +
      '<div><label for="cr">Effort 0-10</label><input id="cr" name="rpe_0to10" type="number" inputmode="decimal" step="0.5" min="0" max="10" required value="' + esc(val(c.rpe_0to10)) + '"></div></div>' +
      (popup ? '<div class="row end pop-btns"><button class="btn" type="button" data-act="later" data-kind="class">Later</button><button class="btn primary" type="submit">Save class</button></div>'
        : '<div class="field"><label for="cn">Note (optional)</label><input id="cn" name="notes" maxlength="300" value="' + esc(c.notes || '') + '"></div>' +
          '<button class="btn primary block" style="margin-top:14px" type="submit">' + (c.type ? 'Update class' : 'Save class') + '</button>') +
      '</form>';
  }
  function viewCheckin() {
    var d = S.date;
    setTop('Check-in', longDate(d));
    if (!isCoach() && d > S.week.today) {
      return '<div class="card"><h3>Check-in opens on the day</h3><p class="muted" style="margin-top:4px">' + esc(longDate(d)) + ' has not happened yet.</p>' +
        '<button class="btn block" style="margin-top:12px" type="button" data-act="pick" data-date="' + S.week.today + '">Go to today</button></div>';
    }
    return '<section><h2>Morning</h2>' + readinessForm(d, false) + '</section>' +
      '<section><h2>Football class</h2>' + (isADay(d) ? '' : '<p class="muted small" style="margin-bottom:8px">Not an A day. Fill this in only if class met.</p>') +
      (classWorkouts(d).length ? '<div class="card slim"><p class="small"><strong>WHOOP during class time:</strong> ' + esc(classWorkouts(d).map(workoutText).join('. ')) + '</p><p class="muted small">Heart rate only, so lifting reads low. Compare with the effort rating, do not replace it.</p></div>' : '') +
      schoolForm(d, false) + '<p class="muted small" style="margin-top:8px">Rate the whole class about 30 minutes after it ends. 0 is rest, 10 is the hardest you could go.</p></section>';
  }

  /* ---------- pop-ups: the form that is due opens by itself ---------- */
  function snoozed(kind) { var z = readJson(LS.snooze, {}); return z[kind] && Date.now() < z[kind]; }
  function snooze(kind) { var z = readJson(LS.snooze, {}); z[kind] = Date.now() + 60 * 60000; store(LS.snooze, JSON.stringify(z)); }
  function duePrompt() {
    if (!S.token || !S.week || isCoach()) return null;
    var t = S.week.today;
    if (t !== localToday() || t < S.week.week.start || t > S.week.week.end) return null;
    var force = S.forceOpen;
    if (!rowFor(S.week.readiness, t) && (force || !snoozed('morning'))) return 'morning';
    if (isADay(t) && !rowFor(S.week.school, t) && (force === 'class' || (new Date().getHours() >= 9 && !snoozed('class')))) return 'class';
    return null;
  }
  function maybePrompt() {
    if ($dlg.open || S.busy || typing()) return;
    var k = duePrompt();
    S.forceOpen = null; try { sessionStorage.removeItem('tt_open'); } catch (e) { /* ignore */ }
    if (!k) return;
    var wz = S.week.features && S.week.features.whoop;
    if (k === 'morning' && wz && wz.state === 'connected' && !whoopSleep(whoopFor(S.week.today)) && !maybePrompt.synced) {
      // Ask WHOOP for last night first, so the check-in uses its sleep instead of asking for times.
      maybePrompt.synced = true; S.forceOpen = 'checkin';
      api('whoopSync').catch(function () {}).then(function () { return loadWeek(null, true); });
      return;
    }
    // Prefix ids so labels in the pop-up never point at the same fields on the Check-in page.
    $dlg.innerHTML = (k === 'morning' ? readinessForm(S.week.today, true) : schoolForm(S.week.today, true)).replace(/ (id|for)="(?!dlgTitle)/g, ' $1="p-');
    $dlg.classList.add('tall');
    $dlg.onclick = null;
    $dlg.oncancel = function () { snooze(k); };
    $dlg.showModal();
  }

  /* ---------- progress ---------- */
  function viewProgress() {
    setTop('Progress', '');
    var p = S.progress;
    if (!p) { loadProgress(); return '<p class="muted">Loading progress.</p>'; }
    var h = '<section><h2>Tested lifts</h2>';
    var anyLift = false;
    h += LIFTS.map(function (l) {
      var rows = p.tests.filter(function (t) { return t.test === l[0]; });
      if (!rows.length) return '';
      anyLift = true;
      var last = rows[rows.length - 1], first = rows[0];
      var est = last.kind === '2RM' ? Math.round(last.value / 0.95 / 5) * 5 : last.value;
      var diff = rows.length > 1 && first.kind === last.kind ? last.value - first.value : null;
      return '<div class="card"><div class="stat"><h3>' + l[1] + '</h3><b>' + esc(est) + ' lb</b></div>' +
        '<p class="muted small">' + (last.kind === '2RM' ? 'Estimated max from a 2-rep best of ' + esc(last.value) + ' lb' : 'School max') + ', ' + esc(shortDate(last.date)) +
        (diff !== null ? '. ' + (diff >= 0 ? 'Up ' : 'Down ') + Math.abs(diff) + ' lb since ' + esc(shortDate(first.date)) : '') + '.</p></div>';
    }).join('');
    if (!anyLift) h += '<div class="card"><p class="muted">No lift tests recorded yet. They appear here after the first test week.</p></div>';
    h += '</section>';
    var ath = {}; p.tests.forEach(function (t) { if (t.kind === 'athletic') ath[t.test] = t; });
    if (Object.keys(ath).length) {
      h += '<section><h2>Speed and jumps</h2><div class="card"><ul class="list">' + Object.keys(ath).map(function (k) {
        return '<li class="stat"><span>' + esc(TEST_NAMES[k] || k) + '<br><span class="muted small">' + esc(shortDate(ath[k].date)) + '</span></span><b>' + esc(ath[k].value) + ' ' + esc(ath[k].unit) + '</b></li>';
      }).join('') + '</ul></div></section>';
    }
    var target = p.settings.sleep_target_h || 8, nights = [], sum = 0, n = 0, under = 0, byDate = {};
    p.readiness.forEach(function (r) { byDate[r.date] = r; });
    for (var i = 13; i >= 0; i--) { var d = addDays(p.today, -i), r = byDate[d]; nights.push(r && typeof r.sleep_h === 'number' ? r.sleep_h : null); }
    nights.forEach(function (v) { if (v !== null) { sum += v; n++; if (v < target) under++; } });
    h += '<section><h2>Sleep, last 14 nights</h2><div class="card">' + (n ? '<div class="stat"><span>Average</span><b>' + (Math.round(sum / n * 10) / 10) + ' h</b></div>' +
      '<p class="muted small">' + under + ' of ' + n + ' logged nights under the ' + target + '-hour target.</p>' +
      '<div class="bars" role="img" aria-label="Sleep hours for the last 14 nights">' + nights.map(function (v) {
        return v === null ? '<i class="none" style="height:2px"></i>' : '<i class="' + (v < 6 ? 'low' : '') + '" style="height:' + Math.min(100, Math.round(v / 10 * 100)) + '%"></i>';
      }).join('') + '</div>' : '<p class="muted">No sleep logged yet. Save the morning check-in to start.</p>') + '</div></section>';
    var from7 = addDays(p.today, -6), mc = { ate: 0, light: 0, missed: 0 };
    p.meals.forEach(function (m) { if (m.date >= from7 && mc[m.status] !== undefined) mc[m.status]++; });
    h += '<section><h2>Food, last 7 days</h2><div class="card"><div class="grid3" style="text-align:center">' +
      '<div><b style="font:700 30px/1 var(--display)">' + mc.ate + '</b><br><span class="muted small">Ate</span></div>' +
      '<div><b style="font:700 30px/1 var(--display)">' + mc.light + '</b><br><span class="muted small">Light</span></div>' +
      '<div><b style="font:700 30px/1 var(--display)">' + mc.missed + '</b><br><span class="muted small">Missed</span></div></div>' +
      '<p class="muted small" style="margin-top:8px">Out of 42 planned meals.</p></div></section>';
    var from14 = addDays(p.today, -13), load = 0, cnt = 0;
    p.sessions.concat(p.school).forEach(function (s) { if (s.date >= from14) { load += (Number(s.rpe_0to10) || 0) * (Number(s.duration_min) || 0); cnt++; } });
    h += '<section><h2>Training load, last 14 days</h2><div class="card"><div class="stat"><span>' + cnt + (cnt === 1 ? ' session or class' : ' sessions and classes') + '</span><b>' + Math.round(load) + '</b></div>' +
      '<p class="muted small">Load is effort times minutes, added up.</p></div></section>';
    if (p.body) {
      h += '<section><h2>Body</h2><div class="card">' + (p.body.length ? '<ul class="list">' + p.body.slice(-6).reverse().map(function (b) {
        return '<li class="spread"><span>' + esc(shortDate(b.date)) + '</span><strong>' + (b.weight_lb ? esc(b.weight_lb) + ' lb' : '') + (b.weight_lb && b.waist_in ? ', ' : '') + (b.waist_in ? esc(b.waist_in) + ' in waist' : '') + '</strong></li>';
      }).join('') + '</ul>' : '<p class="muted">No entries yet.</p>') + '</div></section>';
    }
    return h;
  }
  function loadProgress() {
    api('progress').then(function (d) { S.progress = d; }).catch(function (e) { S.progress = S.progress || null; fail(e); S.tab = e.code === 'AUTH_REQUIRED' ? S.tab : 'today'; }).then(render);
  }

  /* ---------- more ---------- */
  function viewMore() {
    setTop('More', isCoach() ? 'Signed in as coach' : 'Signed in');
    if (!S.notes) { api('notes').then(function (d) { S.notes = d.notes; }).catch(function (e) { S.notes = []; fail(e); }).then(render); }
    var h = '<section><h2>Notes</h2><form class="card" data-form="note"><label for="nt">Add a note</label><textarea id="nt" name="text" maxlength="1000" required></textarea>' +
      '<button class="btn primary block" style="margin-top:10px" type="submit">Save note</button></form>';
    if (S.notes && S.notes.length) {
      h += '<div class="card"><ul class="list">' + S.notes.map(function (n, i) {
        var mine = isCoach() || n.author_role === S.role;
        return '<li><p>' + esc(n.text) + '</p><div class="spread"><span class="muted small">' + esc(n.author_role === 'coach' ? 'Coach' : 'Athlete or family') + ', ' + esc(String(n.timestamp).slice(0, 10)) + (n.pending ? ', sending' : '') + '</span>' +
          (mine && !n.pending ? '<button class="btn quiet danger" type="button" data-act="delNote" data-i="' + i + '">Delete</button>' : '') + '</div></li>';
      }).join('') + '</ul></div>';
    } else h += '<p class="muted small" style="margin-top:8px">' + (S.notes ? 'No notes yet.' : 'Loading notes.') + '</p>';
    h += '</section>';
    if (isCoach()) {
      var sec = S.week && S.week.security;
      h += '<section><h2>Coach tools</h2>' +
        '<form class="card" data-form="test"><h3>Add a test result</h3><div class="grid2 field"><div><label for="td">Date</label><input id="td" name="date" type="date" required value="' + esc(S.week ? S.week.today : '') + '"></div>' +
        '<div><label for="tt">Test</label><select id="tt" name="test" required>' + Object.keys(TEST_NAMES).map(function (k) { return '<option value="' + k + '">' + TEST_NAMES[k] + '</option>'; }).join('') + '</select></div></div>' +
        '<div class="grid3 field"><div><label for="tk">Kind</label><select id="tk" name="kind"><option value="school_1RM">School max</option><option value="athletic">Athletic</option><option value="2RM">2-rep best (old)</option></select></div>' +
        '<div><label for="tv">Result</label><input id="tv" name="value" type="number" inputmode="decimal" step="0.01" min="0" required></div>' +
        '<div><label for="tu">Unit</label><select id="tu" name="unit"><option>lb</option><option>s</option><option>in</option><option>ft</option><option>reps</option><option>m</option><option>cm</option></select></div></div>' +
        '<button class="btn block" style="margin-top:12px" type="submit">Save test</button></form>' +
        '<form class="card" data-form="body"><h3>Add weight and waist</h3><div class="grid3 field"><div><label for="bd">Date</label><input id="bd" name="date" type="date" required value="' + esc(S.week ? S.week.today : '') + '"></div>' +
        '<div><label for="bw">Weight lb</label><input id="bw" name="weight_lb" type="number" inputmode="decimal" step="0.1" min="80" max="600"></div>' +
        '<div><label for="bs">Waist in</label><input id="bs" name="waist_in" type="number" inputmode="decimal" step="0.1" min="15" max="80"></div></div>' +
        '<button class="btn block" style="margin-top:12px" type="submit">Save entry</button></form>' +
        '<div class="card"><h3>Sign-in security</h3>' + (sec ? '<p class="small" style="margin-top:6px">Wrong PINs in the last 24 hours: <strong>' + esc(sec.wrongPinsLast24h) + '</strong></p>' +
          (sec.signInsPaused ? '<p class="note stop" style="margin-top:8px">Sign-ins are paused after too many wrong PINs.</p>' : sec.lockedUntil ? '<p class="note warn" style="margin-top:8px">Sign-ins are locked for a few minutes.</p>' : '') +
          '<button class="btn block" style="margin-top:10px" type="button" data-act="unlock">Unlock sign-ins</button>' : '<p class="muted small">Not available offline.</p>') + '</div></section>';
    }
    h += alertsSection() + whoopSection();
    h += '<section><h2>This device</h2><div class="card"><p class="small">' + (S.queue.length ? S.queue.length + ' entries are waiting to send. They stay on this device until they go through.' : 'Everything on this device has been sent.') + '</p>' +
      '<button class="btn block danger" style="margin-top:12px" type="button" data-act="signout">Sign out</button></div>' +
      '<p class="muted small" style="margin-top:10px">Private to one family. Anyone with a PIN can see the plan and logs. Pain is recorded only as yes or no and a body area.</p></section>';
    return h;
  }

  /* ---------- phone alerts ---------- */
  var PUSH = { reg: null, sub: null, checked: false };
  function pushEnv() {
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.navigator.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    var ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    return { ios: ios, standalone: standalone, ok: ok, perm: ok ? Notification.permission : 'unsupported' };
  }
  function deviceName() { var u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : 'Computer'; }
  function b64uBytes(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out;
  }
  function hasPushFeature() { return !!(S.week && S.week.features && S.week.features.push); }
  function prefetchKey() {
    if (store(LS.vapid) || !hasPushFeature() || prefetchKey.busy) return;
    prefetchKey.busy = true;
    api('pushKey').then(function (d) { store(LS.vapid, d.publicKey); }).catch(function () { /* try again later */ }).then(function () { prefetchKey.busy = false; });
  }
  function startPush() {
    if (!('serviceWorker' in navigator)) { PUSH.checked = true; return; }
    navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
      PUSH.reg = reg;
      return reg.pushManager ? reg.pushManager.getSubscription() : null;
    }).then(function (sub) {
      PUSH.sub = sub || null; PUSH.checked = true;
      resavePush();
      if (S.week && !typing()) render();
    }).catch(function () { PUSH.checked = true; });
    navigator.serviceWorker.addEventListener('message', function (ev) {
      var o = ev.data && ev.data.open;
      if (o === 'checkin' || o === 'class') { S.forceOpen = o; S.tab = 'today'; if (S.token) loadWeek(null, true); }
    });
  }
  /* Phones can change their push address; re-send it once a day so reminders keep arriving. */
  function resavePush() {
    if (!PUSH.sub || !S.token || !hasPushFeature() || store(LS.pushSaved) === localToday()) return;
    api('savePush', { subscription: PUSH.sub.toJSON(), device: deviceName() }).then(function () { store(LS.pushSaved, localToday()); }).catch(function () { /* next time */ });
  }
  function pushOn() {
    var key = store(LS.vapid);
    if (!key || !PUSH.reg) { prefetchKey(); toast('One moment, then tap again.'); return; }
    PUSH.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(key) }).then(function (sub) {
      PUSH.sub = sub;
      return api('savePush', { subscription: sub.toJSON(), device: deviceName() });
    }).then(function () {
      store(LS.pushSaved, localToday()); store(LS.banner, 'done'); toast('Alerts are on for this phone.');
    }).catch(function (e) {
      toast(pushEnv().perm === 'denied' ? 'Alerts are blocked. Turn them on in Settings, Notifications, Training.' : (e && e.code ? e.message : 'Alerts could not be turned on. Try again.'));
    }).then(render);
  }
  function pushOff() {
    var sub = PUSH.sub; if (!sub) return;
    var endpoint = sub.endpoint;
    sub.unsubscribe().catch(function () {}).then(function () {
      PUSH.sub = null; store(LS.pushSaved, null);
      return api('removePush', { endpoint: endpoint });
    }).then(function () { toast('Alerts are off for this phone.'); }).catch(fail).then(render);
  }
  function alertsSection() {
    if (!hasPushFeature()) return '';
    var env = pushEnv(), f = S.week.features.push, body;
    prefetchKey();
    if (PUSH.sub) {
      body = '<p class="note ok">Alerts are on for this phone.</p>' +
        '<div class="row" style="margin-top:10px"><button class="btn" type="button" data-act="pushTest">Send a test alert</button><button class="btn quiet danger" type="button" data-act="pushOff">Turn off</button></div>';
    } else if (env.ios && !env.standalone) {
      body = '<p class="small">On iPhone, alerts work only from the home-screen app:</p><ol class="steps small"><li>In Safari, tap the Share button.</li><li>Tap Add to Home Screen, then Add.</li>' +
        '<li>Open Training from the home screen and sign in.</li><li>Come back here and tap Turn on alerts.</li></ol>';
    } else if (!env.ok) {
      body = '<p class="small">This browser cannot show alerts.</p>';
    } else if (env.perm === 'denied') {
      body = '<p class="note warn">Alerts are blocked on this device. On iPhone, turn them on in Settings, Notifications, Training.</p>';
    } else {
      body = '<p class="small">Get a reminder when the morning check-in or the football class entry is still missing.</p>' +
        '<button class="btn primary block" style="margin-top:10px" type="button" data-act="pushOn"' + (PUSH.checked ? '' : ' disabled') + '>Turn on alerts</button>';
    }
    var who = isCoach() ? '<p class="muted small" style="margin-top:10px">Reminders go only to phones signed in with the shared PIN. Phones with alerts on: ' + esc(f.athleteDevices || 0) + ' with the shared PIN, ' + esc((f.devices || 0) - (f.athleteDevices || 0)) + ' with yours.</p>'
      : '<p class="muted small" style="margin-top:10px">Morning reminder around 7 on school days and 9 on other days. On A days, a class reminder around 10, and again after 3 if it is still missing.</p>';
    return '<section><h2>Phone alerts</h2><div class="card">' + body + who + '</div></section>';
  }
  function alertBanner() {
    if (isCoach() || !hasPushFeature() || PUSH.sub || !PUSH.checked || store(LS.banner)) return '';
    var env = pushEnv();
    if (env.ios && !env.standalone) {
      return '<div class="card slim banner"><p class="small">Want reminders on this phone? Add the tracker to your home screen. Steps are under More.</p>' +
        '<div class="row end"><button class="btn quiet" type="button" data-act="bannerOff">Not now</button><button class="btn" type="button" data-tab="more">Show me</button></div></div>';
    }
    if (env.ok && env.perm === 'default') {
      return '<div class="card slim banner"><p class="small">Get a reminder when a check-in is due.</p>' +
        '<div class="row end"><button class="btn quiet" type="button" data-act="bannerOff">Not now</button><button class="btn primary" type="button" data-act="pushOn">Turn on alerts</button></div></div>';
    }
    return '';
  }

  /* ---------- WHOOP ---------- */
  function whoopSection() {
    var wz = S.week && S.week.features && S.week.features.whoop;
    if (!wz || S.role === 'family') return '';
    var body;
    if (wz.state === 'no_keys') {
      body = isCoach() ? '<p class="small">Not set up yet. When the band arrives, open the Sheet and use its tracker menu: WHOOP setup.</p>'
        : '<p class="small">Not set up yet. Your coach turns this on when the band arrives.</p>';
    } else if (wz.state === 'connected') {
      body = '<p class="note ok">Connected. Sleep and recovery fill in each morning.</p>' +
        (wz.lastPull ? '<p class="muted small" style="margin-top:6px">Last update: ' + esc(String(wz.lastPull).slice(0, 16).replace('T', ' at ')) + '</p>' : '') +
        (isCoach() && wz.error && wz.error !== 'RECONNECT' ? '<p class="note warn" style="margin-top:6px">' + esc(wz.error) + '</p>' : '') +
        '<div class="row" style="margin-top:10px"><button class="btn" type="button" data-act="whoopSync">Update now</button>' +
        (isCoach() ? '<button class="btn quiet danger" type="button" data-act="whoopOff">Disconnect</button>' : '') + '</div>';
    } else {
      var fresh = S.whoopLink && Date.now() - S.whoopLink.at < 10 * 60000;
      if (!fresh && !S.whoopLinkBusy) {
        S.whoopLinkBusy = true;
        api('whoopLink').then(function (d) { S.whoopLink = { url: d.url, at: Date.now() }; }).catch(function () { S.whoopLink = null; })
          .then(function () { S.whoopLinkBusy = false; if (S.tab === 'more' && !typing()) render(); });
      }
      body = (wz.state === 'reconnect' ? '<p class="note warn">WHOOP stopped sharing. Connect it again.</p>' : '<p class="small">Sign in to WHOOP once to share sleep and recovery with the tracker. Use the WHOOP account the band is on.</p>') +
        (fresh ? '<a class="btn primary block" style="margin-top:10px" href="' + esc(S.whoopLink.url) + '" target="_blank" rel="noopener">Connect WHOOP</a>'
          : '<button class="btn primary block" style="margin-top:10px" type="button" disabled>Connect WHOOP</button>');
    }
    return '<section><h2>WHOOP</h2><div class="card">' + body + '</div></section>';
  }

  /* ---------- render ---------- */
  function setTop(t, sub) { document.getElementById('topTitle').textContent = t; document.getElementById('topSub').textContent = sub || ''; }
  function render() {
    var signedIn = !!S.token;
    $top.hidden = !signedIn; $tabs.hidden = !signedIn;
    if (!signedIn) { $main.innerHTML = viewPin(render.msg); render.msg = ''; paintSync(); $sync.hidden = true; var pinEl = document.getElementById('pin'); if (pinEl) pinEl.focus(); return; }
    paintSync();
    Array.prototype.forEach.call($tabs.querySelectorAll('button'), function (b) {
      if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (!S.week) { setTop('Training Tracker', ''); $main.innerHTML = '<p class="muted">' + (S.busy ? 'Loading the plan.' : 'The plan could not be loaded.') + '</p>' + (S.busy ? '' : '<button class="btn" style="margin-top:12px" type="button" data-act="reload">Try again</button>'); return; }
    var y = window.scrollY;
    $main.innerHTML = S.tab === 'week' ? viewWeek() : S.tab === 'checkin' ? viewCheckin() : S.tab === 'progress' ? viewProgress() : S.tab === 'more' ? viewMore() : viewToday();
    if (render.keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    render.keepScroll = true;
  }
  function go(tab) { S.tab = tab; render.keepScroll = false; render(); $main.focus({ preventScroll: true }); }

  /* ---------- dialogs ---------- */
  function confirmBox(title, text, yes) {
    return new Promise(function (res) {
      $dlg.innerHTML = '<h2 id="dlgTitle">' + esc(title) + '</h2><p>' + esc(text) + '</p><div class="row end" style="margin-top:16px">' +
        '<button class="btn" type="button" value="no">Cancel</button><button class="btn danger" type="button" value="yes">' + esc(yes) + '</button></div>';
      $dlg.onclick = function (ev) { var v = ev.target.value; if (v === 'yes' || v === 'no') { $dlg.close(); res(v === 'yes'); } };
      $dlg.oncancel = function () { res(false); };
      $dlg.showModal();
    });
  }
  function planRow(key) {
    var k = key.split('|');
    return S.week.plan.filter(function (p) { return p.date === k[0] && p.session === k[1] && p.exercise === k.slice(2).join('|'); })[0];
  }
  function editPlan(key) {
    var p = planRow(key); if (!p) return;
    var v = function (x) { return esc(x === null || x === undefined ? '' : x); };
    $dlg.innerHTML = '<form data-form="plan" data-k="' + esc(key) + '"><h2 id="dlgTitle">' + esc(p.exercise) + '</h2>' +
      '<div class="grid2 field"><div><label for="ps">Sets</label><input id="ps" name="sets" type="number" min="0" max="20" value="' + v(p.sets) + '"></div>' +
      '<div><label for="pr">Reps</label><input id="pr" name="reps" maxlength="20" value="' + v(p.reps) + '"></div></div>' +
      '<div class="grid2 field"><div><label for="pl">Load lb</label><input id="pl" name="load_lb" type="number" step="0.5" min="0" max="1500" value="' + v(p.load_lb) + '"></div>' +
      '<div><label for="pt">Rest seconds</label><input id="pt" name="rest_sec" type="number" min="0" max="900" value="' + v(p.rest_sec) + '"></div></div>' +
      '<div class="field"><label for="pn">Cue | reason</label><textarea id="pn" name="notes" maxlength="500">' + v(p.notes) + '</textarea></div>' +
      '<div class="row end" style="margin-top:14px"><button class="btn" type="button" data-act="closeDlg">Cancel</button><button class="btn primary" type="submit">Save changes</button></div></form>';
    $dlg.onclick = null; $dlg.oncancel = null;
    $dlg.showModal();
  }

  /* After a pop-up is saved, the next form that is due (if any) opens. */
  function closePop(f) {
    if (!f.classList.contains('pop')) return;
    $dlg.close(); $dlg.classList.remove('tall');
    setTimeout(maybePrompt, 400);
  }

  /* ---------- events ---------- */
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-tab],[data-act]'); if (!t) return;
    if (t.dataset.tab) { go(t.dataset.tab); return; }
    var a = t.dataset.act;
    if (a === 'pick') {
      S.date = t.dataset.date;
      if (t.dataset.go) S.tab = t.dataset.go;
      render.keepScroll = !t.dataset.go;
      if (S.date < S.week.week.start || S.date > S.week.week.end) loadWeek(S.date); else render();
    }
    else if (a === 'week') { render.keepScroll = false; loadWeek(t.dataset.date); }
    else if (a === 'reload') loadWeek(S.date);
    else if (a === 'flush') { S.offline = false; flush(); toast('Sending now.'); }
    else if (a === 'closeDlg') $dlg.close();
    else if (a === 'later') { snooze(t.dataset.kind); $dlg.close(); }
    else if (a === 'pushOn') pushOn();
    else if (a === 'pushOff') pushOff();
    else if (a === 'pushTest') { if (PUSH.sub) api('testPush', { endpoint: PUSH.sub.endpoint }).then(function () { toast('Test alert sent. It should arrive in a few seconds.'); }).catch(fail); }
    else if (a === 'bannerOff') { store(LS.banner, 'hidden'); render(); }
    else if (a === 'whoopSync') { toast('Checking WHOOP.'); api('whoopSync').then(function (d) { toast(d.days ? 'WHOOP updated.' : 'No new WHOOP data yet.'); return loadWeek(S.date, true); }).catch(fail); }
    else if (a === 'whoopOff') {
      confirmBox('Disconnect WHOOP?', 'New WHOOP data will stop. Data already saved stays.', 'Disconnect').then(function (ok) {
        if (ok) api('whoopDisconnect').then(function () { toast('WHOOP disconnected.'); return loadWeek(S.date, true); }).catch(fail);
      });
    }
    else if (a === 'meal') {
      var on = t.getAttribute('aria-pressed') === 'true';
      send({ action: 'logMeal', date: S.date, slot: t.dataset.slot, status: on ? null : t.dataset.status });
    } else if (a === 'undoSet') {
      var k = t.dataset.k.split('|'), setNo = Number(t.dataset.set);
      confirmBox('Remove this set?', 'Set ' + setNo + ' of ' + k.slice(2).join('|') + ' will be deleted.', 'Remove set').then(function (ok) {
        if (ok) send({ action: 'deleteSet', date: k[0], session: k[1], exercise: k.slice(2).join('|'), set_no: setNo });
      });
    } else if (a === 'editPlan') editPlan(t.dataset.k);
    else if (a === 'delNote') {
      var n = S.notes[Number(t.dataset.i)];
      confirmBox('Delete this note?', 'This cannot be undone.', 'Delete note').then(function (ok) {
        if (!ok) return;
        api('deleteNote', { timestamp: n.timestamp, author_role: n.author_role, text: n.text }).then(function () { S.notes = null; toast('Note deleted.'); }).catch(fail).then(render);
      });
    } else if (a === 'unlock') {
      api('clearLockout').then(function () { toast('Sign-ins unlocked.'); return loadWeek(S.date, true); }).catch(fail);
    } else if (a === 'signout') {
      var q = S.queue.length;
      confirmBox('Sign out?', q ? q + ' unsent entries on this device will be deleted.' : 'You will need the PIN to sign in again.', 'Sign out').then(function (ok) {
        if (!ok) return;
        api('logout').catch(function () {}).then(function () { signOut(false); });
      });
    }
  });

  document.addEventListener('toggle', function (ev) {
    var d = ev.target; if (d.classList && d.classList.contains('ex')) S.open[d.dataset.k] = d.open;
  }, true);

  document.addEventListener('submit', function (ev) {
    var f = ev.target.closest('form[data-form]'); if (!f) return;
    ev.preventDefault();
    var fd = new FormData(f), kind = f.dataset.form, g = function (n) { return fd.get(n); };
    if (kind === 'login') {
      var btn = f.querySelector('button'); btn.disabled = true;
      var keep = S.token; S.token = null;
      api('login', { pin: String(g('pin')) }).then(function (d) {
        S.token = d.token; S.role = d.role; store(LS.token, d.token); store(LS.role, d.role);
        S.tab = 'today'; S.date = null;
        return loadWeek();
      }).catch(function (e) {
        S.token = keep;
        render.msg = e.code === 'BAD_PIN' ? 'That PIN is not right. ' + (e.info.attemptsLeft || 0) + ' tries left before a 15-minute lock.'
          : e.code === 'NET' ? 'No connection. Check the internet and try again.' : e.message;
        render();
      });
      return;
    }
    if (kind === 'set') {
      var k = f.dataset.k.split('|');
      send({ action: 'logSet', date: k[0], session: k[1], exercise: k.slice(2).join('|'), set_no: Number(f.dataset.set), weight_lb: num(g('weight_lb')), reps: num(g('reps')), rpe: num(g('rpe')) });
      S.open[f.dataset.k] = true;
    } else if (kind === 'session') {
      send({ action: 'logSession', date: S.date, session: f.dataset.session, duration_min: num(g('duration_min')), rpe_0to10: num(g('rpe_0to10')) });
      toast('Session saved.');
    } else if (kind === 'readiness') {
      if (g('pain') === 'yes' && !g('pain_area')) { toast('Choose where the pain is.'); f.querySelector('[name=pain_area]').focus(); return; }
      var rd = f.dataset.date || S.date;
      var op = { action: 'logReadiness', date: rd, bedtime: g('bedtime') || undefined, wake_time: g('wake_time') || undefined, soreness_1to5: num(g('soreness_1to5')), energy_1to5: num(g('energy_1to5')), pain: g('pain'), pain_area: g('pain') === 'yes' ? g('pain_area') : undefined, notes: g('notes') || '' };
      if (f.classList.contains('pop')) op.notes = undefined; // the pop-up has no note box; keep any saved note
      send(op);
      var bfast = g('breakfast');
      if (bfast && bfast !== (breakfastNow(rd) === 'light' ? 'ate' : breakfastNow(rd))) send({ action: 'logMeal', date: rd, slot: 'breakfast', status: bfast });
      toast('Check-in saved.');
      closePop(f);
    } else if (kind === 'school') {
      var heavy = fd.getAll('heavy_lifts');
      if (!heavy.length) { toast('Pick the heavy lifts, or None.'); return; }
      if (heavy.indexOf('none') >= 0 && heavy.length > 1) { toast('None cannot go with other lifts.'); return; }
      var pop = f.classList.contains('pop'), cday = f.dataset.date || S.date, prev = rowFor(S.week.school, cday) || {};
      send({ action: 'logSchool', date: cday, type: g('type'), heavy_lifts: heavy.join(','), main_lifts: pop ? (prev.main_lifts || '') : (g('main_lifts') || ''), duration_min: num(g('duration_min')), rpe_0to10: num(g('rpe_0to10')), notes: pop ? (prev.notes || '') : (g('notes') || '') });
      toast('Class saved.');
      closePop(f);
    } else if (kind === 'note') {
      send({ action: 'addNote', text: String(g('text')).trim() }); toast('Note saved.');
    } else if (kind === 'test') {
      api('addTest', { date: g('date'), test: g('test'), kind: g('kind'), value: num(g('value')), unit: g('unit') }).then(function () { S.progress = null; toast('Test saved.'); f.reset(); }).catch(fail);
    } else if (kind === 'body') {
      api('logBody', { date: g('date'), weight_lb: num(g('weight_lb')), waist_in: num(g('waist_in')) }).then(function () { S.progress = null; toast('Entry saved.'); f.reset(); }).catch(fail);
    } else if (kind === 'plan') {
      var p = planRow(f.dataset.k);
      var fields = { sets: num(g('sets')) === undefined ? null : num(g('sets')), reps: g('reps') || null, load_lb: num(g('load_lb')) === undefined ? null : num(g('load_lb')), rest_sec: num(g('rest_sec')) === undefined ? null : num(g('rest_sec')), notes: g('notes') || null };
      api('updatePlanRow', { date: p.date, session: p.session, order: p.order, fields: fields }).then(function () { $dlg.close(); toast('Plan row updated.'); return loadWeek(S.date, true); }).catch(fail);
    }
  });

  window.addEventListener('online', function () { S.offline = false; flush(); });
  setInterval(function () { if (S.queue.length) { S.offline = false; flush(); } }, 30000);
  /* Keeps an open or restored page current: newest site files first, then newest data. */
  function checkVersion() {
    return fetch('version.txt?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (v) {
      v = String(v).trim();
      var tried = null; try { tried = sessionStorage.getItem('tt_reloaded'); } catch (e) { /* ignore */ }
      if (!/^\d+$/.test(v) || v === VERSION || tried === v) return;
      try { sessionStorage.setItem('tt_reloaded', v); } catch (e) { /* ignore */ }
      location.replace(location.pathname + '?v=' + v + '&r=' + Date.now().toString(36));
    }).catch(function () { /* offline: keep what is loaded */ });
  }
  function typing() {
    var el = document.activeElement;
    return $dlg.open || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }
  function refresh() {
    if (document.hidden) return;
    checkVersion();
    if (!S.token || !S.week || S.busy || typing()) return;
    if (Date.now() - (S.loadedAt || 0) < 20000) return;
    S.loadedAt = Date.now();
    var newDay = S.week.today !== localToday();
    if (newDay) S.date = null;
    S.progress = null; S.notes = null;
    loadWeek(newDay ? null : S.date, true);
  }
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pageshow', function (ev) { if (ev.persisted) refresh(); });
  window.addEventListener('focus', refresh);

  /* ---------- start ---------- */
  (function () {
    var m = /[?&]open=(checkin|class)\b/.exec(location.search);
    try {
      if (m) { sessionStorage.setItem('tt_open', m[1]); history.replaceState(null, '', location.pathname); }
      S.forceOpen = sessionStorage.getItem('tt_open');
    } catch (e) { S.forceOpen = m ? m[1] : null; }
  })();
  $dlg.addEventListener('close', function () { $dlg.classList.remove('tall'); });
  startPush();
  checkVersion();
  if (S.token) {
    // Show the last saved copy of this week at once, then replace it with fresh data.
    var saved = readJson(LS.weeks, {})[monday(localToday())];
    if (saved) { S.week = saved; S.date = localToday(); S.queue.forEach(applyLocal); render(); loadWeek(null, true); }
    else loadWeek();
  } else render();
})();
