const socket = io({ transports: ['websocket', 'polling'], reconnection: true, reconnectionAttempts: Infinity });
let room = null, authorized = false, raceStarted = false, finished = false;
let roster = [], positions = new Map(), levels = new Map(), lastFrame = 0, raceStartPerf = 0;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
$('fullscreen').onclick = fullscreen;

(async () => {
  try {
    const r = await fetch('/api/create').then(x => x.json());
    room = r.code;
    $('qr').src = r.qr;
    $('code').textContent = r.code;
    $('hostLogin').classList.remove('hidden');
  } catch {
    $('hostMessage').textContent = 'Не удалось создать комнату. Обнови страницу.';
  }
})();

$('hostLoginBtn').onclick = () => {
  const pin = $('hostPinInput').value.trim();
  if (!pin) { $('hostMessage').textContent = 'Введи PIN ведущего.'; return; }
  socket.emit('host:join', { room, pin });
};
$('hostPinInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('hostLoginBtn').click(); });
socket.on('host:authorized', () => {
  authorized = true;
  $('hostLogin').classList.add('hidden');
  $('hostControls').classList.remove('hidden');
  $('hostMessage').textContent = '';
});
socket.on('host:error', m => { $('hostMessage').textContent = m; });
socket.on('state', s => {
  if (!authorized || raceStarted) return;
  const ready = s.players.filter(p => p.ready).length;
  $('playerCount').textContent = `${s.players.length} УЧАСТНИКОВ · ГОТОВЫ ${ready}`;
  $('players').innerHTML = s.players.length ? s.players.map((p, i) =>
    `<div class="player-row"><b>${i+1}. ${esc(p.name)}</b><span class="${p.ready?'ready':'not-ready'}">${p.ready?'МИКРОФОН ✓':'РАЗРЕШИТЬ МИКРОФОН'}</span></div>`
  ).join('') : '<div class="empty">ОЖИДАНИЕ ИГРОКОВ…</div>';
  $('start').disabled = ready === 0 || s.status !== 'lobby';
});
$('start').onclick = () => socket.emit('host:start');

socket.on('raceStart', data => {
  if (!authorized) return;
  raceStarted = true; finished = false;
  roster = data.players || [];
  positions = new Map(); levels = new Map();
  document.body.innerHTML = `<main class="screen race-screen">
    <button id="fullscreen" class="fullscreen-btn">⛶ ПОЛНЫЙ ЭКРАН</button>
    <div class="race-title">SCREAM RACE</div>
    <div class="race-info">КРИЧИТЕ ГРОМЧЕ! ФИНИШ НЕ РАНЬШЕ 30 СЕКУНД</div>
    <div class="track-wrap" id="track"></div>
  </main><div class="watermark">by: @mansflow.kz</div>`;
  $('fullscreen').onclick = fullscreen;
  $('track').innerHTML = roster.map((p, i) => {
    positions.set(p.player, 0); levels.set(p.player, 0);
    return `<div class="racer" id="racer${p.player}">
      <span class="racer-label">${i+1}. ${esc(p.name)}</span>
      <span class="racer-line"><i id="line${p.player}"></i></span>
    </div>`;
  }).join('');
  raceStartPerf = performance.now();
  lastFrame = 0;
  requestAnimationFrame(frame);
});

socket.on('voiceBatch', data => {
  if (!raceStarted || finished) return;
  for (const item of data.levels || []) levels.set(Number(item.player), Number(item.level) || 0);
});

function frame(now) {
  if (!raceStarted || finished) return;
  const dt = Math.min(0.05, lastFrame ? (now-lastFrame)/1000 : 0);
  lastFrame = now;
  const elapsed = now - raceStartPerf;
  const minTimePassed = elapsed >= 30000;
  let firstFinisher = null;
  for (const p of roster) {
    const id = p.player;
    const current = positions.get(id) || 0;
    const raw = levels.get(id) || 0;
    // Smooth noisy microphone input. Maximum progress rate is 3.15%/sec,
    // so even continuous maximum volume cannot finish before ~31.7 seconds.
    const voice = Math.max(0, Math.min(1, (raw - 0.035) / 0.75));
    const speed = 0.10 + voice * 3.05;
    const next = Math.min(100, current + speed * dt);
    positions.set(id, next);
    const line = $('line' + id);
    if (line) line.style.width = `${next}%`;
    if (next >= 100 && minTimePassed && firstFinisher === null) firstFinisher = id;
  }
  if (firstFinisher !== null) {
    finished = true; raceStarted = false;
    socket.emit('host:finish', { winner: firstFinisher });
    return;
  }
  requestAnimationFrame(frame);
}

socket.on('result', ({ winnerName }) => {
  raceStarted = false; finished = true;
  document.body.innerHTML = `<main class="screen result-screen">
    <button id="fullscreen" class="fullscreen-btn">⛶ ПОЛНЫЙ ЭКРАН</button>
    <div class="brand">SCREAM RACE</div>
    <div class="brand-sub">🏆 ПОБЕДИТЕЛЬ 🏆</div>
    <div class="winner-name">${esc(winnerName || 'УЧАСТНИК')}</div>
    <button id="newGame" class="main-btn">НОВАЯ ИГРА</button>
  </main><div class="watermark">by: @mansflow.kz</div>`;
  $('fullscreen').onclick = fullscreen;
  $('newGame').onclick = () => location.reload();
});
