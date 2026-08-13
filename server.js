const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  path: '/numberrecall/socket.io',
  cors: {
    origin: ["http://localhost:5173", "http://localhost:3000", "https://goblinpowered.com"],
    methods: ["GET", "POST"]
  }
});

// Serve static files from React build at /numberrecall
app.use('/numberrecall', express.static(path.join(__dirname, 'client/dist')));

// Game state
const rooms = new Map();

// Reconnection grace period (ms) - how long a disconnected player's slot is held
const RECONNECT_GRACE_MS = 30000;

// Generate a random sequence
function generateSequence(length) {
  return Array.from({ length }, () => Math.floor(Math.random() * 10));
}

// Get level config
function getLevelConfig(level) {
  return {
    digits: Math.min(2 + level, 15),
    memorizeTime: Math.max(1.5, 3 - (level * 0.1)),
    title: [
      'Initiate', 'Novice', 'Apprentice', 'Adept', 'Expert',
      'Master', 'Grandmaster', 'Sage', 'Oracle', 'Transcendent',
      'Legendary', 'Mythical', 'Divine', 'Cosmic', 'Infinite'
    ][Math.min(level - 1, 14)]
  };
}

// Create a new room
function createRoom(name, isPrivate, gameMode, hostId, hostName) {
  const roomId = uuidv4().slice(0, 8);
  const room = {
    id: roomId,
    name: name || `Room ${roomId}`,
    isPrivate,
    gameMode, // 'versus' or 'coop'
    hostId,
    players: new Map(),
    state: 'lobby', // lobby, countdown, memorize, input, results, gameover
    level: 1,
    currentSequence: [],
    roundResults: new Map(),
    // Versus mode
    deaths: new Map(), // playerId -> death count
    // Coop mode
    coopDeaths: 0,
    maxCoopDeaths: 3,
    createdAt: Date.now()
  };
  rooms.set(roomId, room);
  return room;
}

// Get public rooms list
function getPublicRooms() {
  const publicRooms = [];
  rooms.forEach((room, id) => {
    if (!room.isPrivate && room.state === 'lobby') {
      // Only count connected players
      let connectedCount = 0;
      room.players.forEach(p => {
        if (!p.disconnectedAt) connectedCount++;
      });
      publicRooms.push({
        id,
        name: room.name,
        gameMode: room.gameMode,
        playerCount: connectedCount,
        maxPlayers: 8
      });
    }
  });
  return publicRooms;
}

// Get room state for clients
function getRoomState(room) {
  const players = [];
  room.players.forEach((player, id) => {
    players.push({
      id,
      name: player.name,
      ready: player.ready,
      score: player.score,
      deaths: room.deaths.get(id) || 0,
      isHost: id === room.hostId,
      currentInput: player.currentInput || [],
      completed: player.completed || false,
      passed: player.passed || false,
      disconnected: !!player.disconnectedAt
    });
  });

  return {
    id: room.id,
    name: room.name,
    isPrivate: room.isPrivate,
    gameMode: room.gameMode,
    hostId: room.hostId,
    state: room.state,
    level: room.level,
    levelConfig: getLevelConfig(room.level),
    currentSequence: room.state === 'memorize' ? room.currentSequence : [],
    sequenceLength: room.currentSequence.length,
    players,
    coopDeaths: room.coopDeaths,
    maxCoopDeaths: room.maxCoopDeaths
  };
}

// Remove any players whose sockets are no longer connected.
// This prevents stale players from blocking ready checks.
function pruneDisconnectedPlayers(room) {
  const disconnectedIds = [];

  room.players.forEach((_, id) => {
    if (!io.sockets.sockets.get(id)) {
      disconnectedIds.push(id);
    }
  });

  if (disconnectedIds.length === 0) return false;

  disconnectedIds.forEach((id) => {
    room.players.delete(id);
    room.deaths.delete(id);
  });

  if (room.hostId && !room.players.has(room.hostId)) {
    room.hostId = room.players.keys().next().value;
  }

  return true;
}

// Check if all players are ready
function allPlayersReady(room) {
  if (room.players.size < 2) return false;
  let allReady = true;
  room.players.forEach(player => {
    if (!player.ready) allReady = false;
  });
  return allReady;
}

// Check if round is complete
function checkRoundComplete(room) {
  let allDone = true;
  room.players.forEach(player => {
    if (!player.completed) allDone = false;
  });
  return allDone;
}

// Process round results
function processRoundResults(room) {
  const results = {
    passed: [],
    failed: [],
    roundOver: false,
    gameOver: false,
    winner: null
  };

  room.players.forEach((player, id) => {
    if (player.passed) {
      results.passed.push({ id, name: player.name, score: player.roundScore });
    } else {
      results.failed.push({ id, name: player.name });
    }
  });

  if (room.gameMode === 'versus') {
    // In versus, each failure is a death
    results.failed.forEach(({ id }) => {
      const currentDeaths = room.deaths.get(id) || 0;
      room.deaths.set(id, currentDeaths + 1);
    });

    // Check for elimination (3 deaths)
    const activePlayers = [];
    room.players.forEach((player, id) => {
      if ((room.deaths.get(id) || 0) < 3) {
        activePlayers.push(id);
      }
    });

    if (activePlayers.length <= 1) {
      results.gameOver = true;
      if (activePlayers.length === 1) {
        const winnerId = activePlayers[0];
        results.winner = {
          id: winnerId,
          name: room.players.get(winnerId).name,
          score: room.players.get(winnerId).score
        };
      }
    }
  } else {
    // Coop mode - only count as death if everyone fails
    if (results.passed.length === 0) {
      room.coopDeaths++;
      if (room.coopDeaths >= room.maxCoopDeaths) {
        results.gameOver = true;
      }
    }
  }

  return results;
}

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Send initial room list
  socket.emit('roomList', getPublicRooms());

  // Create room
  socket.on('createRoom', ({ name, isPrivate, gameMode, playerName, sessionToken }) => {
    const room = createRoom(name, isPrivate, gameMode, socket.id, playerName);
    
    room.players.set(socket.id, {
      name: playerName,
      ready: false,
      score: 0,
      currentInput: [],
      completed: false,
      passed: false,
      roundScore: 0,
      sessionToken: sessionToken || null,
      disconnectedAt: null
    });
    room.deaths.set(socket.id, 0);

    socket.join(room.id);
    socket.roomId = room.id;

    socket.emit('roomJoined', getRoomState(room));
    io.emit('roomList', getPublicRooms());
  });

  // Join room
  socket.on('joinRoom', ({ roomId, playerName, sessionToken }) => {
    const room = rooms.get(roomId);
    
    if (!room) {
      socket.emit('error', { message: 'Room not found' });
      return;
    }

    if (room.state !== 'lobby') {
      socket.emit('error', { message: 'Game already in progress' });
      return;
    }

    if (room.players.size >= 8) {
      socket.emit('error', { message: 'Room is full' });
      return;
    }

    room.players.set(socket.id, {
      name: playerName,
      ready: false,
      score: 0,
      currentInput: [],
      completed: false,
      passed: false,
      roundScore: 0,
      sessionToken: sessionToken || null,
      disconnectedAt: null
    });
    room.deaths.set(socket.id, 0);

    socket.join(roomId);
    socket.roomId = roomId;

    socket.emit('roomJoined', getRoomState(room));
    socket.to(roomId).emit('playerJoined', getRoomState(room));
    io.emit('roomList', getPublicRooms());
  });

  // Toggle ready
  socket.on('toggleReady', () => {
    const room = rooms.get(socket.roomId);
    if (!room || room.state !== 'lobby') return;

    const player = room.players.get(socket.id);
    if (player) {
      player.ready = !player.ready;
      io.to(room.id).emit('roomUpdate', getRoomState(room));

      // Check if all ready to start
      if (allPlayersReady(room)) {
        startGame(room);
      }
    }
  });

  // Host can change game mode while in lobby
  socket.on('setGameMode', ({ gameMode }) => {
    const room = rooms.get(socket.roomId);
    if (!room || room.state !== 'lobby') return;
    if (socket.id !== room.hostId) return;

    if (gameMode !== 'versus' && gameMode !== 'coop') return;
    if (room.gameMode === gameMode) return;

    room.gameMode = gameMode;

    // Reset mode-specific counters so the lobby starts clean.
    room.coopDeaths = 0;
    room.players.forEach((_, id) => {
      room.deaths.set(id, 0);
    });

    io.to(room.id).emit('roomUpdate', getRoomState(room));
    io.emit('roomList', getPublicRooms());
  });

  // Start game (host only, or auto when all ready)
  function startGame(room) {
    room.state = 'countdown';
    room.level = 1;
    room.coopDeaths = 0;
    
    // Reset all player scores and deaths
    room.players.forEach((player, id) => {
      player.score = 0;
      player.ready = false;
      room.deaths.set(id, 0);
    });

    io.to(room.id).emit('gameStart', getRoomState(room));
    io.emit('roomList', getPublicRooms());

    // Start countdown
    let count = 3;
    const countdownInterval = setInterval(() => {
      io.to(room.id).emit('countdown', count);
      count--;
      if (count < 0) {
        clearInterval(countdownInterval);
        startMemorizePhase(room);
      }
    }, 1000);
  }

  function startMemorizePhase(room) {
    const config = getLevelConfig(room.level);
    room.currentSequence = generateSequence(config.digits);
    room.state = 'memorize';

    // Reset player round state
    room.players.forEach(player => {
      player.currentInput = [];
      player.completed = false;
      player.passed = false;
      player.roundScore = 0;
    });

    io.to(room.id).emit('memorizeStart', {
      ...getRoomState(room),
      sequence: room.currentSequence,
      memorizeTime: config.memorizeTime
    });

    // After memorize time, start input phase
    setTimeout(() => {
      startInputPhase(room);
    }, config.memorizeTime * 1000 + 500);
  }

  function startInputPhase(room) {
    room.state = 'input';
    // Send sequence to clients for local validation (immediate feedback)
    io.to(room.id).emit('inputStart', {
      ...getRoomState(room),
      sequence: room.currentSequence
    });
  }

  // Player input
  socket.on('playerInput', ({ input, index }) => {
    const room = rooms.get(socket.roomId);
    if (!room || room.state !== 'input') return;

    const player = room.players.get(socket.id);
    if (!player || player.completed) return;

    player.currentInput = input;

    // Broadcast input to other players (for live view)
    socket.to(room.id).emit('playerInputUpdate', {
      playerId: socket.id,
      input,
      index
    });

    // Check if input is complete
    if (input.length === room.currentSequence.length) {
      const correct = input.every((digit, i) => digit === room.currentSequence[i]);
      player.completed = true;
      player.passed = correct;

      if (correct) {
        player.roundScore = room.currentSequence.length * 100;
        player.score += player.roundScore;
      }

      io.to(room.id).emit('playerComplete', {
        playerId: socket.id,
        passed: correct,
        score: player.score
      });

      // Check if round is complete
      if (checkRoundComplete(room)) {
        endRound(room);
      }
    }
  });

  // Player failed (wrong input)
  socket.on('playerFailed', () => {
    const room = rooms.get(socket.roomId);
    if (!room || room.state !== 'input') return;

    const player = room.players.get(socket.id);
    if (!player || player.completed) return;

    player.completed = true;
    player.passed = false;

    io.to(room.id).emit('playerComplete', {
      playerId: socket.id,
      passed: false,
      score: player.score
    });

    if (checkRoundComplete(room)) {
      endRound(room);
    }
  });

  function endRound(room) {
    room.state = 'results';
    const results = processRoundResults(room);

    io.to(room.id).emit('roundEnd', {
      ...getRoomState(room),
      results,
      correctSequence: room.currentSequence
    });

    if (results.gameOver) {
      setTimeout(() => {
        // Enter gameover and require explicit confirmation to return to lobby.
        room.state = 'gameover';

        // Clear ready flags so all players must confirm returning to lobby.
        room.players.forEach(player => {
          player.ready = false;
        });

        io.to(room.id).emit('gameOver', {
          ...getRoomState(room),
          winner: results.winner
        });
      }, 3000);
    }
  }

  // Ready for next round
  socket.on('readyNextRound', () => {
    const room = rooms.get(socket.roomId);
    if (!room || room.state !== 'results') return;

    const player = room.players.get(socket.id);
    if (player) {
      player.ready = true;
      io.to(room.id).emit('roomUpdate', getRoomState(room));

      if (allPlayersReady(room)) {
        room.level++;
        room.players.forEach(p => p.ready = false);
        
        // Countdown for next round
        room.state = 'countdown';
        io.to(room.id).emit('roomUpdate', getRoomState(room));

        let count = 3;
        const countdownInterval = setInterval(() => {
          io.to(room.id).emit('countdown', count);
          count--;
          if (count < 0) {
            clearInterval(countdownInterval);
            startMemorizePhase(room);
          }
        }, 1000);
      }
    }
  });

  // Return to lobby
  socket.on('returnToLobby', () => {
    const room = rooms.get(socket.roomId);
    if (!room) return;

    // Returning to lobby is a per-player confirmation during gameover.
    // Everyone currently in the room must confirm.
    if (room.state !== 'gameover') return;

    // Guard against ghost players (e.g. abrupt tab close).
    pruneDisconnectedPlayers(room);

    const player = room.players.get(socket.id);
    if (!player) return;

    player.ready = true;
    io.to(room.id).emit('roomUpdate', getRoomState(room));

    let everyoneConfirmed = room.players.size > 0;
    room.players.forEach(p => {
      if (!p.ready) everyoneConfirmed = false;
    });

    if (!everyoneConfirmed) return;

    room.state = 'lobby';
    room.level = 1;
    room.currentSequence = [];
    room.coopDeaths = 0;

    room.players.forEach((p, id) => {
      p.ready = false;
      p.score = 0;
      p.currentInput = [];
      p.completed = false;
      p.passed = false;
      p.roundScore = 0;
      room.deaths.set(id, 0);
    });

    io.to(room.id).emit('roomUpdate', getRoomState(room));
    io.emit('roomList', getPublicRooms());
  });

  // Leave room
  socket.on('leaveRoom', () => {
    handleLeaveRoom(socket, true);
  });

  // Disconnect
  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    handleLeaveRoom(socket);
  });

  function handleLeaveRoom(socket, permanent = false) {
    const room = rooms.get(socket.roomId);
    if (!room) return;

    const player = room.players.get(socket.id);
    
    // If permanent leave (explicit "leave room" click) or player has no session token, remove immediately
    if (permanent || !player?.sessionToken) {
      room.players.delete(socket.id);
      room.deaths.delete(socket.id);
      socket.leave(socket.roomId);

      if (room.players.size === 0) {
        rooms.delete(socket.roomId);
      } else {
        if (socket.id === room.hostId) {
          // Find first connected player to be new host
          for (const [pid, p] of room.players) {
            if (!p.disconnectedAt) {
              room.hostId = pid;
              break;
            }
          }
        }
        io.to(room.id).emit('playerLeft', getRoomState(room));
      }
      io.emit('roomList', getPublicRooms());
      socket.roomId = null;
      return;
    }

    // Mark as disconnected but keep the slot for reconnection
    player.disconnectedAt = Date.now();
    socket.leave(socket.roomId);
    
    // Transfer host if needed to a connected player
    if (socket.id === room.hostId) {
      for (const [pid, p] of room.players) {
        if (!p.disconnectedAt) {
          room.hostId = pid;
          break;
        }
      }
    }

    io.to(room.id).emit('playerLeft', getRoomState(room));
    io.emit('roomList', getPublicRooms());
    socket.roomId = null;
  }

  // Request room list
  socket.on('getRooms', () => {
    socket.emit('roomList', getPublicRooms());
  });

  // Rejoin room after disconnect/refresh
  socket.on('rejoinRoom', ({ roomId, sessionToken }) => {
    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('rejoinFailed', { reason: 'Room no longer exists' });
      return;
    }

    // Find player with matching session token
    let oldSocketId = null;
    let player = null;
    for (const [sid, p] of room.players) {
      if (p.sessionToken === sessionToken) {
        oldSocketId = sid;
        player = p;
        break;
      }
    }

    if (!player) {
      socket.emit('rejoinFailed', { reason: 'Session not found in room' });
      return;
    }

    // If old socket is still connected, force disconnect it (handles rapid refresh)
    const oldSocket = io.sockets.sockets.get(oldSocketId);
    if (oldSocket && oldSocket.connected && oldSocket.id !== socket.id) {
      // Don't run normal disconnect handler - just clean up the socket
      oldSocket.leave(roomId);
      oldSocket.roomId = null;
      oldSocket.disconnect(true);
    }

    // Swap the socket ID: remove old entry, add new one
    const deaths = room.deaths.get(oldSocketId) || 0;
    room.players.delete(oldSocketId);
    room.deaths.delete(oldSocketId);

    player.disconnectedAt = null;
    room.players.set(socket.id, player);
    room.deaths.set(socket.id, deaths);

    // Update host if the rejoining player was host
    if (room.hostId === oldSocketId) {
      room.hostId = socket.id;
    }

    socket.join(roomId);
    socket.roomId = roomId;

    // Send full state to rejoining player
    socket.emit('rejoinSuccess', {
      roomState: getRoomState(room),
      gameState: room.state,
      sequence: (room.state === 'memorize' || room.state === 'input') ? room.currentSequence : []
    });

    // Notify others
    socket.to(roomId).emit('playerRejoined', getRoomState(room));
    io.emit('roomList', getPublicRooms());
  });

  // Check if room exists (for direct links)
  socket.on('checkRoom', (roomId) => {
    const room = rooms.get(roomId);
    socket.emit('roomExists', { 
      exists: !!room, 
      roomId,
      inProgress: room ? room.state !== 'lobby' : false
    });
  });
});

// Cleanup old empty rooms and disconnected players periodically
setInterval(() => {
  const now = Date.now();
  rooms.forEach((room, roomId) => {
    // Prune players who have been disconnected past grace period
    for (const [playerId, player] of room.players) {
      if (player.disconnectedAt && now - player.disconnectedAt > RECONNECT_GRACE_MS) {
        room.players.delete(playerId);
        room.deaths.delete(playerId);
        // Transfer host if needed
        if (room.hostId === playerId) {
          for (const [pid, p] of room.players) {
            if (!p.disconnectedAt) {
              room.hostId = pid;
              break;
            }
          }
        }
        io.to(room.id).emit('playerLeft', getRoomState(room));
      }
    }

    // Delete empty rooms
    if (room.players.size === 0 && now - room.createdAt > 60000) {
      rooms.delete(roomId);
    }
  });
  io.emit('roomList', getPublicRooms());
}, 5000);

// Catch-all route for React app at /numberrecall
app.get('/numberrecall*', (req, res) => {
  res.sendFile(path.join(__dirname, 'client/dist/index.html'));
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
