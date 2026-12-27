import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import crypto from 'crypto';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 20000,
  pingTimeout: 30000,
  maxHttpBufferSize: 1e5,
  perMessageDeflate: false,
  cors: { origin: true, methods: ['GET', 'POST'] }
});

app.use(express.static('public'));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'scream-race' }));

const rooms = new Map();
const HOST_PIN = String(process.env.HOST_PIN || '246810');
const MIN_RACE_MS = 30000;
const MAX_PLAYERS = 500;
const makeCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();

function publicState(r) {
  return {
    code: r.code,
    status: r.status,
    players: [...r.players.values()].map(p => ({
      player: p.player, name: p.name, ready: p.ready, connected: p.connected
    }))
  };
}
function sendState(r) { io.to(r.code).emit('state', publicState(r)); }

app.get('/api/create', async (req, res) => {
  let code = makeCode();
  while (rooms.has(code)) code = makeCode();
  const room = {
    code, status: 'lobby', players: new Map(), nextPlayer: 0,
    host: null, startedAt: null, winner: null
  };
  rooms.set(code, room);
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const join = `${proto}://${req.get('host')}/play.html?room=${code}`;
  const qr = await QRCode.toDataURL(join, { width: 520, margin: 2, errorCorrectionLevel: 'H' });
  res.json({ code, join, qr });
});

app.get('/api/room/:code', (req, res) => {
  const r = rooms.get(String(req.params.code || '').toUpperCase());
  if (!r) return res.status(404).json({ error: 'Комната не найдена' });
  res.json(publicState(r));
});

io.on('connection', socket => {
  socket.on('host:join', ({ room, pin } = {}) => {
    const r = rooms.get(String(room || '').toUpperCase());
    if (!r) return socket.emit('host:error', 'Комната не найдена. Обнови страницу ведущего.');
    if (String(pin || '') !== HOST_PIN) return socket.emit('host:error', 'Неверный PIN ведущего.');
    if (r.host && r.host !== socket.id && io.sockets.sockets.get(r.host)?.connected) {
      return socket.emit('host:error', 'Экран ведущего уже подключён к этой комнате.');
    }
    r.host = socket.id;
    socket.data.hostRoom = r.code;
    socket.join(r.code);
    socket.emit('host:authorized');
    socket.emit('state', publicState(r));
  });

  socket.on('player:join', ({ room, name, token } = {}) => {
    const r = rooms.get(String(room || '').toUpperCase());
    const cleanName = String(name || '').trim().slice(0, 18);
    if (!r) return socket.emit('joinError', 'Комната не найдена. Проверь QR-код.');
    if (r.status !== 'lobby') return socket.emit('joinError', 'Гонка уже началась. Подключиться можно к следующей игре.');
    if (!cleanName) return socket.emit('joinError', 'Введи своё имя.');
    if (r.players.size >= MAX_PLAYERS) return socket.emit('joinError', `В комнате максимум ${MAX_PLAYERS} участников.`);
    // A reconnecting socket with the same session token reclaims its existing lane.
    token = String(token || '');
    const existing = token ? [...r.players.values()].find(p => p.token === token) : null;
    if (existing) {
      const oldSocketId = existing.id;
      r.players.delete(oldSocketId);
      existing.id = socket.id;
      existing.connected = true;
      r.players.set(socket.id, existing);
      existing.name = cleanName;
      socket.data.room = r.code;
      socket.data.player = existing.player;
      socket.data.token = existing.token;
      socket.join(r.code);
      socket.emit('playerAssigned', { player: existing.player, name: existing.name, room: r.code, ready: existing.ready });
      sendState(r);
      return;
    }
    const player = r.nextPlayer++;
    const sessionToken = crypto.randomBytes(16).toString('hex');
    const p = { id: socket.id, player, name: cleanName, ready: false, connected: true, token: sessionToken, level: 0 };
    r.players.set(socket.id, p);
    socket.data.room = r.code;
    socket.data.player = player;
    socket.data.token = sessionToken;
    socket.join(r.code);
    socket.emit('playerAssigned', { player, name: cleanName, room: r.code, token: sessionToken, ready: false });
    sendState(r);
  });

  socket.on('player:ready', () => {
    const r = rooms.get(socket.data.room);
    const p = r?.players.get(socket.id);
    if (!r || !p || r.status !== 'lobby') return;
    p.ready = true;
    sendState(r);
  });

  socket.on('host:start', () => {
    const r = rooms.get(socket.data.hostRoom);
    if (!r || r.host !== socket.id || r.status !== 'lobby') return;
    const roster = [...r.players.values()].filter(p => p.ready && p.connected);
    if (!roster.length) return socket.emit('host:error', 'Пока никто не разрешил доступ к микрофону.');
    r.status = 'race';
    r.startedAt = Date.now();
    r.winner = null;
    for (const p of roster) p.level = 0;
    io.to(r.code).emit('raceStart', {
      startedAt: r.startedAt,
      minimumDuration: MIN_RACE_MS,
      players: roster.map(p => ({ player: p.player, name: p.name }))
    });
    sendState(r);
  });

  socket.on('player:voice', ({ level } = {}) => {
    const r = rooms.get(socket.data.room);
    const p = r?.players.get(socket.id);
    if (!r || r.status !== 'race' || !p || !p.ready) return;
    p.level = Math.max(0, Math.min(1, Number(level) || 0));
  });

  socket.on('host:finish', ({ winner } = {}) => {
    const r = rooms.get(socket.data.hostRoom);
    if (!r || r.host !== socket.id || r.status !== 'race' || r.winner !== null) return;
    if (Date.now() - r.startedAt < MIN_RACE_MS) return;
    const winnerNumber = Number(winner);
    const p = [...r.players.values()].find(x => x.player === winnerNumber && x.ready);
    if (!p) return;
    r.winner = winnerNumber;
    r.status = 'result';
    io.to(r.code).emit('result', { winner: winnerNumber, winnerName: p.name });
    sendState(r);
  });

  socket.on('host:newGame', () => {
    const r = rooms.get(socket.data.hostRoom);
    if (!r || r.host !== socket.id) return;
    r.status = 'lobby';
    r.startedAt = null;
    r.winner = null;
    r.players.clear();
    r.nextPlayer = 0;
    sendState(r);
  });

  socket.on('disconnect', () => {
    const roomCode = socket.data.room;
    const r = roomCode ? rooms.get(roomCode) : null;
    if (r && socket.data.player !== undefined) {
      const p = r.players.get(socket.id);
      if (p) {
        p.connected = false;
        p.level = 0;
        // Keep the lane in a race/result so the winner/order cannot shift mid-game.
        if (r.status === 'lobby') r.players.delete(socket.id);
      }
      if (r.status === 'lobby') sendState(r);
    }
    const hr = socket.data.hostRoom ? rooms.get(socket.data.hostRoom) : null;
    if (hr && hr.host === socket.id) hr.host = null;
  });
});

// Coalesce microphone levels: one compact update per room every 100 ms.
setInterval(() => {
  for (const r of rooms.values()) {
    if (r.status !== 'race' || !r.host) continue;
    const levels = [...r.players.values()].map(p => ({ player: p.player, level: p.connected ? p.level : 0 }));
    io.to(r.host).emit('voiceBatch', { levels, at: Date.now() });
  }
}, 100);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`Scream Race running on port ${PORT}`));
