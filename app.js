import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, onValue, runTransaction, remove } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

// ===== LOGIC =====
const keyOf = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);
const SEATS = ['1','2','3','4'];
const next = s => String(Number(s) % 4 + 1);
const partner = s => next(next(s));
const team = s => (s === '1' || s === '3') ? 'teamA' : 'teamB';
const hand = (g, s) => (g.hands && g.hands[s]) || [];
const pips = h => h.reduce((n, t) => n + t.a + t.b, 0);
function sides(g, t) {
  if (!g.board || !g.board.length) return ['right'];
  const { left, right } = g.openEnds, out = [];
  if (t.a === left || t.b === left) out.push('left');
  if (t.a === right || t.b === right) out.push('right');
  return out;
}
const canPlay = (g, s) => hand(g, s).some(t => sides(g, t).length);

function deal(prev, openers) {
  const deck = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) deck.push({ a, b });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const hands = {};
  SEATS.forEach((s, i) => hands[s] = deck.slice(i * 7, i * 7 + 7));
  const first = !openers;
  if (first) openers = [SEATS.find(s => hands[s].some(t => t.a === 6 && t.b === 6))];
  return { v: (prev?.v || 0) + 1, status: 'playing', phase: 'play', round: first ? 1 : prev.round + 1,
    scores: first ? { teamA: 0, teamB: 0 } : prev.scores, hands, board: [],
    turn: openers[0], openers, mustSix: first };
}

function place(g, seat, t, side) {
  const board = g.board || [];
  if (!board.length) {
    board.push({ left: t.a, right: t.b, bySeat: seat });
    g.first = keyOf(t.a, t.b);
  } else if (side === 'left') {
    const end = g.openEnds.left;
    board.unshift({ left: t.a === end ? t.b : t.a, right: end, bySeat: seat });
  } else {
    const end = g.openEnds.right;
    board.push({ left: end, right: t.a === end ? t.b : t.a, bySeat: seat });
  }
  g.board = board;
  g.openEnds = { left: board[0].left, right: board[board.length - 1].right };
}

// winner = null means a tie between the two teams
function endRound(g, winner, locked, locker) {
  const sums = {};
  SEATS.forEach(s => sums[s] = pips(hand(g, s)));
  let points = 0;
  if (winner) {
    const win = team(winner);
    points = SEATS.filter(s => team(s) !== win).reduce((n, s) => n + sums[s], 0);
    g.scores[win] += points;
    g.lastWinnerTeam = win;
  }
  // locked: the locker opens. Normal end: either player of the scoring team opens.
  const openers = locked ? [locker] : SEATS.filter(s => team(s) === team(winner));
  g.last = { locked, winner: winner || '0', points, sums };
  g.openers = openers;
  g.turn = openers[0];
  g.phase = 'over';
  if (g.scores.teamA >= 151 || g.scores.teamB >= 151) g.status = 'finished';
}

// Checks for domino (out) or lock. Returns true if the round ended.
function checkEnd(g, lastPlayer, outSeat) {
  if (outSeat) { endRound(g, outSeat, false); return true; }
  if (SEATS.some(s => canPlay(g, s))) return false;
  const min = Math.min(...SEATS.map(s => pips(hand(g, s))));
  const low = SEATS.filter(s => pips(hand(g, s)) === min);
  const tie = new Set(low.map(team)).size > 1;
  endRound(g, tie ? null : low[0], true, lastPlayer);
  return true;
}

// If the player in turn is blocked, the player before him gives a tile right away.
function settle(g) {
  if (g.status === 'playing' && g.phase === 'play' && (g.board || []).length && !canPlay(g, g.turn)) {
    g.phase = 'help';
    g.giver = next(next(next(g.turn)));
    g.note = `المقعد ${g.turn} قعد`;
  }
  return g;
}

// ===== solo: 2 or 3 players, boneyard, draw =====
function dealSolo(players, prev, openers) {
  const deck = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) deck.push({ a, b });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const hands = {}, scores = {};
  players.forEach(p => { hands[p] = deck.splice(0, 7); scores['p' + p] = 0; });
  let must = '';
  if (!openers) {
    // highest double opens; if nobody has a double, the heaviest tile
    const rank = t => (t.a === t.b ? 100 : 0) + t.a + t.b + Math.max(t.a, t.b) / 10;
    let best;
    players.forEach(p => hands[p].forEach(t => { if (!best || rank(t) > rank(best.t)) best = { p, t }; }));
    openers = [best.p];
    must = keyOf(best.t.a, best.t.b);
  }
  return { v: (prev?.v || 0) + 1, mode: 'solo', players, status: 'playing', phase: 'play',
    round: openers && prev ? prev.round + 1 : 1, scores: prev ? prev.scores : scores,
    hands, stock: deck, board: [], turn: openers[0], openers, must };
}

function endSolo(g, winner, locked, locker) {
  const sums = {};
  g.players.forEach(p => sums[p] = pips(hand(g, p)));
  let points = 0;
  if (winner) {
    points = g.players.filter(p => p !== winner).reduce((n, p) => n + sums[p], 0);
    g.scores['p' + winner] += points;
  }
  g.last = { locked, winner: winner || '0', points, sums };
  g.openers = [winner || locker];
  g.turn = g.openers[0];
  g.phase = 'over';
  if (g.players.some(p => g.scores['p' + p] >= 151)) g.status = 'finished';
}

const lockedSolo = g => !(g.stock || []).length && !g.players.some(p => canPlay(g, p));
function lockSolo(g, locker) {
  const min = Math.min(...g.players.map(p => pips(hand(g, p))));
  const low = g.players.filter(p => pips(hand(g, p)) === min);
  endSolo(g, low.length > 1 ? null : low[0], true, locker);
}
// Next player; with an empty boneyard, players who cannot play are skipped.
function advance(g, from) {
  const after = p => g.players[(g.players.indexOf(p) + 1) % g.players.length];
  let p = after(from);
  while (!(g.stock || []).length && !canPlay(g, p)) p = after(p);
  g.turn = p;
}

function applySolo(g, seat, act) {
  if (g.status !== 'playing' || g.phase !== 'play' || g.turn !== seat) return;
  const opening = !(g.board || []).length, h = hand(g, seat), stock = g.stock || [];
  g.note = '';
  if (act.type === 'draw') {
    if (opening || canPlay(g, seat) || !stock.length) return;
    h.push(stock.pop());
    g.hands[seat] = h;
    g.stock = stock;
    g.note = `المقعد ${seat} سحب صاي`;
    if (lockedSolo(g)) lockSolo(g, g.lastBy);
    else if (!stock.length && !canPlay(g, seat)) advance(g, seat);
    return g;
  }
  const t = h[act.i];
  if (act.type !== 'play' || !t || (opening && g.must && keyOf(t.a, t.b) !== g.must) || !sides(g, t).includes(act.side)) return;
  h.splice(act.i, 1);
  g.hands[seat] = h;
  place(g, seat, t, act.side);
  g.lastBy = seat;
  g.must = '';
  if (!h.length) endSolo(g, seat, false);
  else if (lockedSolo(g)) lockSolo(g, seat);
  else advance(g, seat);
  return g;
}

// Applies one action to g. Returns the new state, or undefined if illegal.
function apply(g, seat, act) {
  if (g.mode === 'solo') return applySolo(g, seat, act);
  if (g.status !== 'playing') return;
  const opening = g.phase === 'play' && !(g.board || []).length;
  if (g.phase === 'over') return;
  if (g.phase === 'help') {
    const passer = g.turn;
    if (seat !== g.giver || act.type !== 'help') return;
    const h = hand(g, seat), t = h[act.i];
    if (!t) return;
    const ok = sides(g, t);
    if (ok.length && !ok.includes(act.side)) return;
    h.splice(act.i, 1);
    g.hands[seat] = h;
    if (ok.length) {
      place(g, seat, t, act.side);
      g.lastBy = seat;
      g.note = `المقعد ${seat} نزّل صاي بدل المقعد ${passer}`;
      if (checkEnd(g, seat, h.length ? null : seat)) return g;
    } else {
      g.hands[passer] = [...hand(g, passer), t];
      g.note = `المقعد ${passer} استلم صاي من المقعد ${seat}`;
      if (!h.length) { endRound(g, seat, false); return g; }
    }
    g.phase = 'play';
    g.turn = next(passer);
    return settle(g);
  }
  if (!(opening ? g.openers.includes(seat) : g.turn === seat)) return;
  if (act.type !== 'play') return;
  const h = hand(g, seat), t = h[act.i];
  if (!t || (opening && g.mustSix && !(t.a === 6 && t.b === 6)) || !sides(g, t).includes(act.side)) return;
  h.splice(act.i, 1);
  g.hands[seat] = h;
  place(g, seat, t, act.side);
  g.lastBy = seat;
  g.note = '';
  g.mustSix = false;
  if (!checkEnd(g, seat, h.length ? null : seat)) g.turn = next(seat);
  return settle(g);
}
// ===== UI =====
const db = getDatabase(initializeApp({ databaseURL: "https://domino-78948-default-rtdb.firebaseio.com" }));
const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), n => 'abcdefghijklmnopqrstuvwxyz0123456789'[n % 36]).join('');
const url = new URL(location.href);
const found = url.searchParams.get('g');
const roomId = /^[a-z0-9]{10}$/.test(found || '') ? found : null;
const store = url.searchParams.has('test') ? sessionStorage : localStorage;
const key = 'domino_' + roomId;
let me = null;
try { me = JSON.parse(store.getItem(key)); } catch {}
let room = {}, sel = null, busy = false, loaded = !roomId, askDelete = false, askRestart = false, choosing = false;
const $ = id => document.getElementById(id);
const say = m => $('msg').textContent = m;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const mySeat = () => me && room.seats?.[me.seat]?.token === me.token ? me.seat : null;
const name = s => esc(room.seats?.[s]?.name || 'المقعد ' + s);

async function join(seat) {
  if (mySeat()) return;
  const token = rand(), nm = $('name').value.trim().slice(0, 20);
  if (!nm) return say('اكتب اسمك أولًا');
  me = { seat, token };
  try { store.setItem(key, JSON.stringify(me)); } catch {}
  try {
    const r = await runTransaction(ref(db, `rooms/${roomId}/seats/${seat}`),
      cur => cur === null ? { name: nm, joinedAt: Date.now(), token } : undefined, { applyLocally: false });
    say(r.committed ? '' : 'المقعد مشغول، اختر غيره');
  } catch { say('تعذر الحجز. تأكد من رفع القواعد'); }
  render();
}

async function createRoom(mode) {
  const nm = $('name').value.trim().slice(0, 20);
  if (!nm) return say('اكتب اسمك أولًا');
  const id = rand(), token = rand();
  say('جاري إنشاء الروم…');
  try {
    store.setItem('domino_' + id, JSON.stringify({ seat: '1', token }));
    const r = await runTransaction(ref(db, `rooms/${id}/seats/1`),
      cur => cur === null ? { name: nm, joinedAt: Date.now(), token, mode } : undefined, { applyLocally: false });
    if (!r.committed) return say('حاول مرة أخرى');
    url.searchParams.set('g', id);
    location.href = url.href;
  } catch (e) { say('خطأ: ' + e.message); }
}

async function commit(fn) {
  if (busy) return;
  busy = true;
  const seen = room.game?.v || 0;
  try {
    const r = await runTransaction(ref(db, `rooms/${roomId}/game`), g => {
      if ((g?.v || 0) !== seen) return g === null ? null : undefined;
      return fn(g);
    }, { applyLocally: false });
    if (!r.committed) say('لم تُقبل الحركة، حاول مرة أخرى');
  } catch (e) { say('خطأ: ' + e.message); }
  busy = false; sel = null; render();
}
const move = act => { const s = mySeat(); commit(g => {
  if (!g) return g;
  const out = apply(g, s, act);
  if (out) out.v++; // the rules require a new version on every write
  return out;
}); };

const PIPS = [[], [4], [2,6], [2,4,6], [0,2,6,8], [0,2,4,6,8], [0,2,3,5,6,8]];
const half = n => `<span class="half">${[0,1,2,3,4,5,6,7,8].map(i => `<i class="${PIPS[n].includes(i) ? 'on' : ''}"></i>`).join('')}</span>`;
const tile = (a, b, v) => `<span class="tile ${v ? 'v' : ''}" aria-label="${a}-${b}">${half(a)}${half(b)}</span>`;
const btn = (label, data, off) => `<button ${data} ${off ? 'disabled' : ''}>${label}</button>`;

function render() {
  const seats = room.seats || {}, g = room.game, s = mySeat();
  let h = '';
  $('copy').hidden = !room.seats?.['1'];
  if (!loaded) return;
  if (!room.seats?.['1']) {
    const old = $('name')?.value || '';
    $('app').innerHTML = `<div class="panel"><p>${roomId ? 'هذا الروم غير موجود أو انحذف. أنشئ روم جديد.' : 'اكتب اسمك وأنشئ روم. تصير أنت اللاعب 1 (الأدمن).'}</p>
      <input id="name" maxlength="20" placeholder="اكتب اسمك"> ${choosing ? `<div class="row">${btn('روم زوجي (4 لاعبين)', 'data-act="duo"')}${btn('روم فردي (2 أو 3)', 'data-act="solo"')}</div>` : btn('أنشئ روم', 'data-act="create"')}</div>`;
    $('name').value = old;
    return;
  }
  const solo = seats['1'].mode === 'solo', order = solo ? ['1', '2', '3'] : SEATS;
  if (!s) {
    h = `<div class="panel"><p>اختر رقم مقعدك ${solo ? '(كل لاعب لوحده)' : '(1 و3 ضد 2 و4)'}</p><input id="name" maxlength="20" placeholder="اكتب اسمك">
      <div class="row">${order.map(n => btn(seats[n] ? `${n}: ${name(n)}` : `مقعد ${n}`, `data-join="${n}"`, seats[n])).join('')}</div></div>`;
    const old = $('name')?.value || '';
    $('app').innerHTML = h;
    $('name').value = old;
    return;
  }
  const sc = g?.scores || { teamA: 0, teamB: 0 };
  if (s === '1') h += '<div class="row">' + (g ? btn(askRestart ? 'اضغط مرة ثانية للتأكيد' : 'أعد الجيم من الصفر', 'data-act="restart"') : '') +
    btn(askDelete ? 'اضغط مرة ثانية للحذف' : 'احذف الروم', 'data-act="delete"') + '</div>';
  if (!g) {
    const full = solo ? order.filter(n => seats[n]).length >= 2 : SEATS.every(n => seats[n]);
    h += `<div class="row">${order.map(n => `<span class="player">${n}. ${seats[n] ? name(n) : 'شاغر'}${n === s ? ' (أنت)' : ''}</span>`).join('')}</div>`;
    h += s === '1' && full ? btn('بدء اللعبة', 'data-act="start"') : `<p>${full ? 'بانتظار المضيف ليبدأ' : solo ? 'بانتظار لاعب ثاني على الأقل' : 'بانتظار اكتمال المقاعد الأربعة'}</p>`;
    $('app').innerHTML = h;
    return;
  }

  const players = solo ? g.players : SEATS;
  if (!players.includes(s)) { $('app').innerHTML = h + '<p>الجيم بدأ بدونك، انتظر الأدمن يعيده.</p>'; return; }
  if (solo) h += `<div class="scores">${players.map(p => `<div class="score solo"><span>${name(p)}</span><b>${sc['p' + p]}</b></div>`).join('')}</div><small>الهدف 151 · باقي للسحب: ${(g.stock || []).length}</small>`;
  else h += `<div class="scores"><div class="score"><span>${name('1')} و${name('3')}</span><b>${sc.teamA}</b></div><small>الهدف 151</small><div class="score"><span>${name('2')} و${name('4')}</span><b>${sc.teamB}</b></div></div>`;
  const around = (n, pos) => `<div class="seat ${pos} ${g.phase !== 'over' && g.turn === n ? 'turn' : ''}" data-seat="${n}"><span>${name(n)} (${hand(g, n).length})</span>${pos === 'me' ? '' : `<div class="backs">${'<i class="back-tile"></i>'.repeat(hand(g, n).length)}</div>`}</div>`;
  const boardAt = h.length;
  const others = players.map((_, i) => players[(players.indexOf(s) + i) % players.length]).slice(1);
  const places = !solo ? ['right', 'top', 'left'] : others.length === 1 ? ['top'] : ['right', 'left'];
  h += `<div class="table">${others.map((n, i) => around(n, places[i])).join('')}${boardHTML(g)}${around(s, 'me')}</div><p>${esc(g.note || '')}</p>`;
  const opening = g.phase === 'play' && !(g.board || []).length;
  const myTurn = g.phase === 'play' && (opening ? g.openers.includes(s) : g.turn === s);
  const helping = g.phase === 'help' && g.giver === s;
  const mine = hand(g, s);
  const usable = t => helping || (myTurn && sides(g, t).length > 0 && !(g.mustSix && !(t.a === 6 && t.b === 6)) && !(opening && g.must && keyOf(t.a, t.b) !== g.must));

  if (g.phase === 'over') {
    const L = g.last, table = h.slice(boardAt);
    h = h.slice(0, boardAt);
    h += `<div class="panel"><h2>${g.status === 'finished' ? `فاز ${solo ? name(L.winner) : sc.teamA >= 151 ? 'فريق 1+3' : 'فريق 2+4'} باللعبة` : L.winner === '0' ? 'تقفيل متعادل، لا نقاط' : `${L.locked ? 'تقفيل: ' : ''}${name(L.winner)} فاز، +${L.points}${solo ? '' : ' لفريقه'}`}</h2>
      ${players.map(n => `<div class="row">${name(n)} (${L.sums[n]}): ${hand(g, n).map(t => tile(t.a, t.b)).join('')}</div>`).join('')}
      ${g.status === 'finished' ? '<p>اللاعب 1 يقدر يعيد الجيم</p>' : s === '1' ? btn('النزلة التالية', 'data-act="start"') : '<p>بانتظار المضيف</p>'}</div>` + table; // result first, table under it
  } else {
    const who = opening && g.openers.length > 1 ? g.openers.map(name).join(' أو ') : name(g.turn);
    h += `<p><b>${helping ? `${name(g.turn)} قعد: اختر صاي وعبّره` : g.phase === 'help' ? `${name(g.giver)} يختار صاي يعبّره` : myTurn ? 'دورك' : 'الدور: ' + who}</b></p>`;
    h += `<div class="row hand">${mine.map((t, i) => `<button class="pick ${sel === i ? 'sel' : ''}" data-i="${i}" ${usable(t) ? '' : 'disabled'}>${tile(t.a, t.b, true)}</button>`).join('')}</div>`;
    const stuck = solo && myTurn && !opening && !canPlay(g, s);
    if (stuck && (g.stock || []).length) h += btn('اسحب صاي', 'data-act="draw"');
    if (sel !== null && mine[sel]) {
      const ok = sides(g, mine[sel]);
      h += '<div class="row">';
      if (ok.length === 2) h += btn(`نزّل على طرف ${g.openEnds.left} (يسار)`, 'data-side="left"') + btn(`نزّل على طرف ${g.openEnds.right} (يمين)`, 'data-side="right"');
      else h += btn(ok.length ? 'نزّل القطعة' : 'عبّر هذا الصاي', `data-side="${ok[0] || 'none'}"`);
      h += '</div>';
    }
  }
  $('app').innerHTML = h;
  fit();
  animateNew(g);
  const blocked = g.turn === s && (g.phase === 'help' || (solo && g.phase === 'play' && (g.board || []).length && !canPlay(g, s)));
  const mark = g.round + ':' + (g.board || []).length;
  if (blocked && toasted !== mark) {
    toasted = mark;
    const m = document.createElement('div');
    m.className = 'toast';
    m.textContent = 'اكعد مطي';
    document.body.append(m);
    setTimeout(() => m.remove(), 2500);
  }
}

function newGame() {
  if (room.seats?.['1']?.mode === 'solo') {
    const players = ['1', '2', '3'].filter(n => room.seats[n]);
    return players.length >= 2 ? dealSolo(players) : undefined;
  }
  return SEATS.every(n => room.seats?.[n]) ? deal(null) : undefined;
}

$('app').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || Date.now() < noClick) return;
  const d = b.dataset, g = room.game;
  if (d.join) join(d.join);
  else if (d.i !== undefined) { sel = Number(d.i); render(); }
  else if (d.side) move({ type: g.phase === 'help' ? 'help' : 'play', i: sel, side: d.side });
  else if (d.act === 'create') {
    if (!$('name').value.trim()) return say('اكتب اسمك أولًا');
    choosing = true; render();
  }
  else if (d.act === 'duo' || d.act === 'solo') createRoom(d.act);
  else if (d.act === 'delete') {
    if (mySeat() !== '1') return;
    if (!askDelete) { askDelete = true; askRestart = false; return render(); }
    askDelete = false;
    remove(ref(db, `rooms/${roomId}`)).then(() => say('انحذف الروم'), err => say('خطأ: ' + err.message));
  }
  else if (d.act === 'restart') {
    if (mySeat() !== '1') return;
    if (!askRestart) { askRestart = true; askDelete = false; return render(); }
    askRestart = false;
    commit(cur => cur ? { ...newGame(), v: cur.v + 1 } : cur);
  }
  else if (d.act === 'start') commit(cur => {
    if (mySeat() !== '1') return;
    if (cur && cur.status !== 'finished') {
      if (cur.phase !== 'over') return;
      return cur.mode === 'solo' ? dealSolo(cur.players, cur, cur.openers) : deal(cur, cur.openers);
    }
    const n = newGame();
    if (n) n.v = (cur?.v || 0) + 1;
    return n;
  });
  else if (d.act) move({ type: d.act });
});
// ===== snake board, drag, throw =====
let toasted = 0, spots = {}, seenKeys = null, pending = null, drag = null, noClick = 0;
// The first tile stays in the middle; each arm grows from it and turns at the edge.
const HALF = 5.5; // half of the table width, in tile-halves
function layout(g) {
  const b = g.board || [], out = [], slots = [];
  if (!b.length) return { out, slots: [{ side: 'right', x: 0, y: 0, n: '⬇' }] };
  const start = Math.max(0, b.findIndex(t => keyOf(t.left, t.right) === g.first));
  const f = b[start], fd = f.left === f.right;
  out.push({ t: f, x: 0, y: 0, v: fd, p: f.left, q: f.right });
  const arm = (list, side, dir, turn) => {
    let x = dir * (fd ? .5 : 1), y = 0, corner = false;
    for (const t of list) {
      const double = t.left === t.right, len = double ? 1 : 2;
      const inner = side === 'right' ? t.left : t.right, outer = side === 'right' ? t.right : t.left;
      if (corner && double) x += dir; // keeps a double clear of the corner tile
      corner = false;
      if (Math.abs(x + dir * len) <= HALF - 1) {
        out.push({ t, x: x + dir * len / 2, y, v: double, p: dir > 0 ? inner : outer, q: dir > 0 ? outer : inner });
        x += dir * len;
      } else { // corner: stand the tile up and continue the other way
        out.push({ t, x: x + dir * .5, y: y + turn * .5, v: true, p: turn > 0 ? inner : outer, q: turn > 0 ? outer : inner });
        x += dir;
        y += turn * 2;
        dir = -dir;
        corner = true;
      }
    }
    const room = Math.abs(x + dir * 2) <= HALF - 1;
    slots.push({ side, x: x + dir * .55, y: room ? y : y + turn * .5, n: g.openEnds[side] });
  };
  arm(b.slice(start + 1), 'right', 1, 1);
  arm(b.slice(0, start).reverse(), 'left', -1, -1);
  return { out, slots };
}
function boardHTML(g) {
  const { out, slots } = layout(g);
  return '<div class="board">' + out.map(o =>
    `<span class="played" data-k="${keyOf(o.t.left, o.t.right)}" data-by="${o.t.bySeat}" data-x="${o.x}" data-y="${o.y}" data-w="${o.v ? 1 : 2}" data-h="${o.v ? 2 : 1}">${tile(o.p, o.q, o.v)}</span>`).join('') +
    slots.map(o => `<span class="slot" data-slot="${o.side}" data-x="${o.x}" data-y="${o.y}" data-w="1" data-h="1">${o.n}</span>`).join('') + '</div>';
}
// Sizes the tiles. They only shrink if the chain would leave the table.
function fit() {
  const board = document.querySelector('.board');
  if (!board) return;
  const items = [...board.children].map(el => ({ el, x: +el.dataset.x, y: +el.dataset.y, w: +el.dataset.w, h: +el.dataset.h }));
  const u = Math.min(34, board.clientWidth / (HALF * 2),
    ...items.map(o => (board.clientHeight / 2 - 4) / (Math.abs(o.y) + o.h / 2)));
  board.style.setProperty('--u', u + 'px');
  items.forEach(o => {
    o.el.style.left = board.clientWidth / 2 + (o.x - o.w / 2) * u + 'px';
    o.el.style.top = board.clientHeight / 2 + (o.y - o.h / 2) * u + 'px';
  });
}
function animateNew(g) {
  if (!g) { seenKeys = null; return; }
  const now = new Set((g.board || []).map(t => keyOf(t.left, t.right)));
  if (seenKeys && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.querySelectorAll('.played').forEach(el => {
      if (seenKeys.has(el.dataset.k)) return;
      const mine = pending?.k === el.dataset.k ? pending : null;
      const src = mine || document.querySelector(`[data-seat="${el.dataset.by}"]`)?.getBoundingClientRect();
      if (!src) return;
      const to = el.getBoundingClientRect();
      const spin = !mine || mine.thrown ? 720 : 0;
      el.animate([{ transform: `translate(${src.left - to.left}px, ${src.top - to.top}px) rotate(${spin}deg) scale(1.4)` }, { transform: 'none' }],
        { duration: spin ? 900 : 400, easing: 'cubic-bezier(.2,.8,.3,1)' });
      if (mine) pending = null;
    });
  }
  const table = document.querySelector('.board')?.getBoundingClientRect(), fresh = {};
  document.querySelectorAll('.played').forEach(el => {
    if (!seenKeys?.has(el.dataset.k)) { fresh[el.dataset.k] = { x: el.offsetLeft, y: el.offsetTop }; return; }
    const old = spots[el.dataset.k], at = { x: el.offsetLeft, y: el.offsetTop };
    if (old && table && (old.x !== at.x || old.y !== at.y))
      el.animate([{ transform: `translate(${old.x - at.x}px, ${old.y - at.y}px)` }, { transform: 'none' }], { duration: 350, easing: 'ease-out' });
    fresh[el.dataset.k] = at;
  });
  spots = fresh;
  seenKeys = now;
}
$('app').addEventListener('pointerdown', e => {
  const el = e.target.closest('.pick');
  if (!el || el.disabled || busy || drag) return;
  drag = { el, i: Number(el.dataset.i), x: e.clientX, y: e.clientY, trail: [], ghost: null };
});
addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
    drag.ghost = drag.el.firstElementChild.cloneNode(true);
    drag.ghost.classList.add('ghost');
    document.body.append(drag.ghost);
    drag.el.style.opacity = .2;
    document.body.classList.add('dragging');
  }
  drag.ghost.style.left = e.clientX - 20 + 'px';
  drag.ghost.style.top = e.clientY - 40 + 'px';
  drag.trail = [...drag.trail.slice(-4), { y: e.clientY, t: e.timeStamp }];
});
function endDrag(e) {
  const d = drag;
  drag = null;
  if (!d?.ghost) return;
  noClick = Date.now() + 300;
  const from = d.ghost.getBoundingClientRect();
  d.ghost.remove();
  document.body.classList.remove('dragging');
  d.el.style.opacity = '';
  const g = room.game, s = mySeat(), t = g && hand(g, s)[d.i];
  const first = d.trail[0];
  const thrown = first && e.timeStamp > first.t && (e.clientY - first.y) / (e.timeStamp - first.t) < -0.6;
  const board = document.querySelector('.board');
  if (e.type === 'pointercancel' || !t || !board || (!thrown && e.clientY > board.getBoundingClientRect().bottom + 30)) return;
  const ok = sides(g, t);
  let side = ok[0] || 'none';
  if (ok.length === 2) {
    const dist = n => { const r = document.querySelector(`[data-slot="${n}"]`).getBoundingClientRect(); return Math.hypot(e.clientX - r.x, e.clientY - r.y); };
    side = dist('left') < dist('right') ? 'left' : 'right';
  }
  pending = { k: keyOf(t.a, t.b), left: from.left, top: from.top, thrown };
  sel = d.i;
  move({ type: g.phase === 'help' ? 'help' : 'play', i: d.i, side });
}
addEventListener('pointerup', endDrag);
addEventListener('pointercancel', endDrag);
addEventListener('resize', render);

$('copy').onclick = () => {
  const u = new URL(location.href);
  u.searchParams.delete('test');
  navigator.clipboard.writeText(u.href).then(() => say('نُسخ الرابط'), () => say(u.href));
};
if (!roomId) { say(''); render(); }
else onValue(ref(db, `rooms/${roomId}`), snap => {
  if (room.game?.v !== snap.val()?.game?.v) sel = null;
  room = snap.val() || {};
  loaded = true;
  if (!room.game) { seenKeys = null; pending = null; }
  if ($('msg').textContent === 'جاري الاتصال…') say('');
  render();
}, () => say('لا يمكن قراءة الغرفة. ارفع rules.json أولًا'));
