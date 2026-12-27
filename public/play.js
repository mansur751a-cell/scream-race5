const socket = io({ transports: ['websocket', 'polling'], reconnection: true, reconnectionAttempts: Infinity });
const params = new URLSearchParams(location.search);
const room = params.get('room');
const $ = id => document.getElementById(id);
$('room').textContent = room || '—';
let player = null, playerName = '', sessionToken = '', micReady = false, running = false;
let stream = null, audioCtx = null, analyser = null, lastSend = 0, joined = false;
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
$('fullscreen').onclick = fullscreen;

function join() {
  playerName = $('name').value.trim();
  if (!playerName) { $('err').textContent = 'Введи имя'; return; }
  $('joinBtn').disabled = true;
  socket.emit('player:join', { room, name: playerName, token: sessionToken });
}
$('joinBtn').onclick = join;
$('name').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
socket.on('connect', () => {
  if (joined && playerName) socket.emit('player:join', { room, name: playerName, token: sessionToken });
});
socket.on('joinError', m => { $('err').textContent = m; $('joinBtn').disabled = false; });
socket.on('playerAssigned', data => {
  joined = true; player = data.player; playerName = data.name;
  if (data.token) sessionToken = data.token;
  $('join').classList.add('hidden');
  if (data.ready || micReady) {
    $('wait').classList.remove('hidden');
    $('hello').textContent = playerName;
  } else {
    $('micSetup').classList.remove('hidden');
    $('helloMic').textContent = playerName;
  }
});

$('micBtn').onclick = async () => {
  $('micBtn').disabled = true;
  $('micSetupStatus').textContent = 'ЗАПРАШИВАЕМ ДОСТУП К МИКРОФОНУ…';
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Нужен HTTPS и современный Safari или Chrome.');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass();
    await audioCtx.resume();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    micReady = true;
    socket.emit('player:ready');
    $('micSetup').classList.add('hidden');
    $('wait').classList.remove('hidden');
    $('hello').textContent = playerName;
    startMeter();
  } catch (err) {
    $('micSetupStatus').textContent = (err && err.message) ? err.message : 'Не удалось получить доступ. Разреши микрофон в настройках браузера и попробуй снова.';
    $('micBtn').disabled = false;
  }
};

function startMeter() {
  const samples = new Uint8Array(analyser.fftSize);
  const tick = now => {
    if (!micReady) return;
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) { const v = (sample - 128) / 128; sum += v*v; }
    const rms = Math.sqrt(sum / samples.length);
    const level = Math.max(0, Math.min(1, (rms - 0.012) / 0.16));
    $('bar').style.width = `${level*100}%`;
    if (running && socket.connected && now - lastSend >= 100) {
      socket.emit('player:voice', { level });
      lastSend = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
socket.on('raceStart', () => {
  if (!micReady) return;
  running = true;
  $('wait').classList.add('hidden');
  $('control').classList.remove('hidden');
  $('count').textContent = 'GO!';
  setTimeout(() => { if (running) $('count').textContent = ''; }, 700);
});
socket.on('result', () => {
  running = false;
  $('control').classList.add('hidden');
  $('wait').classList.remove('hidden');
  $('hello').textContent = 'ФИНИШ!';
});
window.addEventListener('pagehide', () => {
  try { stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { audioCtx?.close(); } catch {}
});
