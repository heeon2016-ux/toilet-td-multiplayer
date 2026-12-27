const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, 'public')));

// In-memory rooms: code -> { hostId, members: [{ id, name, connected }], mapIdx, started, cleanupTimer }
const rooms = new Map();
const ROOM_KEEP_MS = 10 * 60 * 1000; // Keep room alive 10 min when player switches apps to share code!

function makeCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

function getRoomPayload(code) {
  const r = rooms.get(code);
  if (!r) return null;
  return {
    code,
    hostId: r.hostId,
    mapIdx: r.mapIdx,
    started: r.started,
    members: r.members.map(m => ({ id: m.id, name: m.name, isHost: m.id === r.hostId }))
  };
}

function leaveCurrentRoom(socket, immediate = false) {
  const code = socket.data.roomCode;
  if (!code || !rooms.has(code)) return;
  const r = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;
  if (immediate) {
    r.members = r.members.filter(m => m.id !== socket.id);
    if (r.members.length === 0) {
      if (r.cleanupTimer) clearTimeout(r.cleanupTimer);
      rooms.delete(code);
      return;
    }
    if (r.hostId === socket.id) r.hostId = r.members[0].id;
    io.to(code).emit('room:update', getRoomPayload(code));
  } else {
    // Grace period: mark disconnected instead of deleting the room right away!
    const member = r.members.find(m => m.id === socket.id);
    if (member) member.connected = false;
    const anyConnected = r.members.some(m => m.connected !== false);
    if (!anyConnected) {
      if (r.cleanupTimer) clearTimeout(r.cleanupTimer);
      r.cleanupTimer = setTimeout(() => {
        const cur = rooms.get(code);
        if (cur && !cur.members.some(m => m.connected !== false)) {
          rooms.delete(code);
        }
      }, ROOM_KEEP_MS);
    }
  }
}

io.on('connection', (socket) => {
  socket.data.name = '플레이어';
  socket.data.roomCode = null;

  socket.on('room:quick', ({ name }) => {
    const code = '7777';
    leaveCurrentRoom(socket, true);
    const playerName = String(name || '플레이어').trim().slice(0, 12) || '플레이어';
    socket.data.name = playerName;
    socket.data.roomCode = code;
    if (!rooms.has(code)) {
      rooms.set(code, {
        hostId: socket.id,
        mapIdx: 0,
        started: false,
        cleanupTimer: null,
        members: [{ id: socket.id, name: playerName, connected: true }]
      });
    } else {
      const r = rooms.get(code);
      if (r.cleanupTimer) { clearTimeout(r.cleanupTimer); r.cleanupTimer = null; }
      const existing = r.members.find(m => m.name === playerName);
      if (existing) {
        const wasHost = (r.hostId === existing.id);
        existing.id = socket.id;
        existing.connected = true;
        if (wasHost) r.hostId = socket.id;
      } else if (r.members.length < 4) {
        r.members.push({ id: socket.id, name: playerName, connected: true });
      }
      if (!r.members.some(m => m.id === r.hostId)) r.hostId = socket.id;
    }
    socket.join(code);
    const payload = getRoomPayload(code);
    socket.emit('room:joined', payload);
    io.to(code).emit('room:update', payload);
  });

  socket.on('room:create', ({ name }) => {
    leaveCurrentRoom(socket, true);
    const code = makeCode();
    const playerName = String(name || '방장').trim().slice(0, 12) || '방장';
    socket.data.name = playerName;
    socket.data.roomCode = code;
    rooms.set(code, {
      hostId: socket.id,
      mapIdx: 0,
      started: false,
      cleanupTimer: null,
      members: [{ id: socket.id, name: playerName, connected: true }]
    });
    socket.join(code);
    socket.emit('room:joined', getRoomPayload(code));
  });

  socket.on('room:join', ({ code, name }) => {
    const cleanCode = String(code || '').replace(/\D/g, '').trim();
    const r = rooms.get(cleanCode);
    if (!r) {
      socket.emit('room:error', '없는 방 코드예요! 4자리 숫자를 다시 확인해 주세요.');
      return;
    }
    if (r.cleanupTimer) { clearTimeout(r.cleanupTimer); r.cleanupTimer = null; }
    if (r.members.length >= 4) {
      socket.emit('room:error', '방이 꽉 찼어요! (최대 4명)');
      return;
    }
    leaveCurrentRoom(socket, true);
    const playerName = String(name || '친구').trim().slice(0, 12) || '친구';
    socket.data.name = playerName;
    socket.data.roomCode = cleanCode;
    // If same name reconnects from suspended tab, reuse slot cleanly!
    const existing = r.members.find(m => m.name === playerName && m.connected === false);
    if (existing) {
      const wasHost = (r.hostId === existing.id);
      existing.id = socket.id;
      existing.connected = true;
      if (wasHost) r.hostId = socket.id;
    } else {
      r.members.push({ id: socket.id, name: playerName, connected: true });
    }
    socket.join(cleanCode);
    const payload = getRoomPayload(cleanCode);
    socket.emit('room:joined', payload);
    io.to(cleanCode).emit('room:update', payload);
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom(socket, true);
    socket.emit('room:left');
  });

  socket.on('room:setMap', ({ mapIdx }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const r = rooms.get(code);
    const idx = Math.max(0, Math.min(4, Number(mapIdx) || 0));
    r.mapIdx = idx;
    io.to(code).emit('room:update', getRoomPayload(code));
  });

  socket.on('game:start', ({ mapIdx }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const r = rooms.get(code);
    if (typeof mapIdx === 'number') r.mapIdx = Math.max(0, Math.min(4, mapIdx));
    r.started = true;
    io.to(code).emit('game:started', {
      mapIdx: r.mapIdx,
      by: socket.data.name,
      members: r.members.map(m => m.name)
    });
  });

  // Real-time co-op toilet summon broadcast!
  socket.on('game:spawn', ({ type, lv }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    socket.to(code).emit('game:remoteSpawn', {
      type: String(type || 'basic'),
      lv: Math.max(1, Math.min(10, Number(lv) || 1)),
      by: socket.data.name
    });
  });

  socket.on('game:chat', ({ text }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const clean = String(text || '').trim().slice(0, 80);
    if (!clean) return;
    io.to(code).emit('game:chat', { by: socket.data.name, text: clean });
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket, false);
  });
});

server.listen(PORT, () => {
  console.log(`토타디 2D 픽셀 멀티플레이 서버 실행 중: http://localhost:${PORT}`);
});
