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

function broadcastOnline() {
  const list = [];
  for (const s of io.sockets.sockets.values()) {
    if (s.data && s.data.registered && s.data.name) {
      const fullTag = s.data.tag ? `${s.data.name}#${s.data.tag}` : s.data.name;
      list.push({ id: s.id, name: s.data.name, tag: s.data.tag || '', full: fullTag, inRoom: !!s.data.roomCode });
    }
  }
  io.emit('online:list', list);
}

io.on('connection', (socket) => {
  socket.data.name = '';
  socket.data.tag = '';
  socket.data.registered = false;
  socket.data.roomCode = null;

  socket.on('player:register', ({ name, tag }) => {
    const clean = String(name || '').trim().slice(0, 12);
    if (!clean) return;
    const cleanTag = String(tag || '').replace(/\D/g, '').slice(0, 4);
    socket.data.name = clean;
    if (cleanTag) socket.data.tag = cleanTag;
    socket.data.registered = true;
    const rc = socket.data.roomCode;
    if (rc && rooms.has(rc)) {
      const m = rooms.get(rc).members.find(x => x.id === socket.id);
      if (m) { m.name = cleanTag ? `${clean}#${cleanTag}` : clean; io.to(rc).emit('room:update', getRoomPayload(rc)); }
    }
    broadcastOnline();
  });

  socket.on('invite:send', ({ targetId, targetName, fromName }) => {
    const senderName = String(fromName || socket.data.name || '플레이어').trim().slice(0, 12) || '플레이어';
    socket.data.name = senderName;
    socket.data.registered = true;
    let targetSock = targetId ? io.sockets.sockets.get(targetId) : null;
    if (!targetSock || targetSock.id === socket.id) {
      const tName = String(targetName || '').trim().toLowerCase();
      if (!tName) {
        socket.emit('room:error', '초대할 상대를 선택하거나 닉네임을 입력해 주세요!');
        return;
      }
      for (const s of io.sockets.sockets.values()) {
        const sFull = s.data && s.data.tag ? `${s.data.name}#${s.data.tag}` : (s.data && s.data.name || '');
        if (s.id !== socket.id && s.data && s.data.name && (s.data.name.trim().toLowerCase() === tName || sFull.trim().toLowerCase() === tName)) {
          targetSock = s;
          break;
        }
      }
    }
    if (!targetSock || targetSock.id === socket.id) {
      socket.emit('room:error', `'${targetName || '상대'}'님이 아직 접속 중이 아니에요! (닉네임을 확인해 주세요)`);
      return;
    }
    targetSock.emit('invite:incoming', {
      fromId: socket.id,
      fromName: senderName
    });
    socket.emit('invite:sent', { targetName: targetSock.data.name || '상대' });
    broadcastOnline();
  });

  socket.on('invite:accept', ({ fromId, myName }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    if (!fromSock) {
      socket.emit('room:error', '초대한 상대의 연결이 끊겼어요.');
      return;
    }
    const accepterName = String(myName || socket.data.name || '친구').trim().slice(0, 12) || '친구';
    socket.data.name = accepterName;
    socket.data.registered = true;

    // Put both players into the inviter's room, or create a brand new private room!
    let code = fromSock.data.roomCode;
    if (!code || !rooms.has(code)) {
      code = makeCode();
      rooms.set(code, {
        hostId: fromSock.id,
        mapIdx: 0,
        started: false,
        cleanupTimer: null,
        members: [{ id: fromSock.id, name: fromSock.data.name || '방장', connected: true }]
      });
      fromSock.data.roomCode = code;
      fromSock.join(code);
    }
    const r = rooms.get(code);
    if (r.cleanupTimer) { clearTimeout(r.cleanupTimer); r.cleanupTimer = null; }
    if (socket.data.roomCode && socket.data.roomCode !== code) leaveCurrentRoom(socket, true);
    if (!r.members.some(m => m.id === socket.id) && r.members.length < 4) {
      r.members.push({ id: socket.id, name: accepterName, connected: true });
    }
    socket.data.roomCode = code;
    socket.join(code);

    const payload = getRoomPayload(code);
    fromSock.emit('room:joined', payload);
    socket.emit('room:joined', payload);
    io.to(code).emit('room:update', payload);
    broadcastOnline();
  });

  socket.on('invite:decline', ({ fromId }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    if (fromSock) fromSock.emit('invite:declined', { by: socket.data.name || '상대' });
  });

  // ====== Friend Request / Accept / Decline ======
  socket.on('friend:request', ({ targetId, targetName, fromName }) => {
    const senderName = String(fromName || socket.data.name || '플레이어').trim().slice(0, 12) || '플레이어';
    socket.data.name = senderName;
    socket.data.registered = true;
    let targetSock = targetId ? io.sockets.sockets.get(targetId) : null;
    if (!targetSock || targetSock.id === socket.id) {
      const tName = String(targetName || '').trim().toLowerCase();
      if (!tName) {
        socket.emit('room:error', '친구 등록할 상대를 선택하거나 닉네임을 입력해 주세요!');
        return;
      }
      for (const s of io.sockets.sockets.values()) {
        const sFull = s.data && s.data.tag ? `${s.data.name}#${s.data.tag}` : (s.data && s.data.name || '');
        if (s.id !== socket.id && s.data && s.data.name && (s.data.name.trim().toLowerCase() === tName || sFull.trim().toLowerCase() === tName)) {
          targetSock = s;
          break;
        }
      }
    }
    if (!targetSock || targetSock.id === socket.id) {
      socket.emit('room:error', `'${targetName || '상대'}'님이 아직 접속 중이 아니에요! 상대방의 '내 닉네임'을 확인해 주세요!`);
      return;
    }
    targetSock.emit('friend:incoming', { fromId: socket.id, fromName: senderName });
    socket.emit('friend:sent', { targetName: targetSock.data.name || '상대' });
  });

  socket.on('friend:accept', ({ fromId, fromName, myName }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    const accepterName = String(myName || socket.data.name || '친구').trim().slice(0, 12) || '친구';
    const inviterName = String(fromName || (fromSock && fromSock.data.name) || '친구').trim().slice(0, 12) || '친구';
    socket.emit('friend:added', { name: inviterName });
    if (fromSock) fromSock.emit('friend:added', { name: accepterName });
  });

  socket.on('friend:decline', ({ fromId, myName }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    if (fromSock) fromSock.emit('friend:declined', { by: String(myName || socket.data.name || '상대') });
  });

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

const TIME_LIMITS = [120, 150, 180, 210, 90];

function stopRoomTimer(r) {
  if (r && r.timerInterval) {
    clearInterval(r.timerInterval);
    r.timerInterval = null;
  }
}

function startRoomTimer(code) {
  const r = rooms.get(code);
  if (!r) return;
  stopRoomTimer(r);
  const limit = TIME_LIMITS[r.mapIdx] || 150;
  r.timeLeft = limit;
  io.to(code).emit('game:timer', { timeLeft: r.timeLeft });
  r.timerInterval = setInterval(() => {
    const cur = rooms.get(code);
    if (!cur || !cur.started) { stopRoomTimer(cur); return; }
    cur.timeLeft = Math.max(0, (cur.timeLeft || 0) - 1);
    io.to(code).emit('game:timer', { timeLeft: cur.timeLeft });
    if (cur.timeLeft <= 0) {
      cur.started = false;
      stopRoomTimer(cur);
    }
  }, 1000);
}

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
    startRoomTimer(code);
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
    broadcastOnline();
  });
});

server.listen(PORT, () => {
  console.log(`토타디 2D 픽셀 멀티플레이 서버 실행 중: http://localhost:${PORT}`);
});
