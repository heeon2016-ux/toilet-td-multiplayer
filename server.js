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

// In-memory rooms: code -> { hostId, members: [{ id, name }], mapIdx, started }
const rooms = new Map();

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

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code || !rooms.has(code)) return;
  const r = rooms.get(code);
  r.members = r.members.filter(m => m.id !== socket.id);
  socket.leave(code);
  socket.data.roomCode = null;
  if (r.members.length === 0) {
    rooms.delete(code);
    return;
  }
  if (r.hostId === socket.id) {
    r.hostId = r.members[0].id;
  }
  io.to(code).emit('room:update', getRoomPayload(code));
}

io.on('connection', (socket) => {
  socket.data.name = '플레이어';
  socket.data.roomCode = null;

  socket.on('room:create', ({ name }) => {
    leaveCurrentRoom(socket);
    const code = makeCode();
    const playerName = String(name || '방장').trim().slice(0, 12) || '방장';
    socket.data.name = playerName;
    socket.data.roomCode = code;
    rooms.set(code, {
      hostId: socket.id,
      mapIdx: 0,
      started: false,
      members: [{ id: socket.id, name: playerName }]
    });
    socket.join(code);
    socket.emit('room:joined', getRoomPayload(code));
  });

  socket.on('room:join', ({ code, name }) => {
    const cleanCode = String(code || '').trim();
    const r = rooms.get(cleanCode);
    if (!r) {
      socket.emit('room:error', '없는 방 코드예요! 4자리 숫자를 다시 확인해 주세요.');
      return;
    }
    if (r.members.length >= 4) {
      socket.emit('room:error', '방이 꽉 찼어요! (최대 4명)');
      return;
    }
    leaveCurrentRoom(socket);
    const playerName = String(name || '친구').trim().slice(0, 12) || '친구';
    socket.data.name = playerName;
    socket.data.roomCode = cleanCode;
    r.members.push({ id: socket.id, name: playerName });
    socket.join(cleanCode);
    const payload = getRoomPayload(cleanCode);
    socket.emit('room:joined', payload);
    io.to(cleanCode).emit('room:update', payload);
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom(socket);
    socket.emit('room:left');
  });

  socket.on('game:start', ({ mapIdx }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const r = rooms.get(code);
    if (r.hostId !== socket.id) return;
    r.mapIdx = Number(mapIdx) || 0;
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
    leaveCurrentRoom(socket);
  });
});

server.listen(PORT, () => {
  console.log(`토타디 2D 픽셀 멀티플레이 서버 실행 중: http://localhost:${PORT}`);
});
