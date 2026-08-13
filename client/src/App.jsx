import { useState, useEffect, useCallback, useRef } from 'react'
import { io } from 'socket.io-client'

// Socket connection
const socket = io(window.location.hostname === 'localhost' ? 'http://localhost:3001' : '/', {
  path: '/numberrecall/socket.io'
})

// Session token for reconnection (persists across refresh within same tab)
function getSessionToken() {
  let token = sessionStorage.getItem('sessionToken')
  if (!token) {
    token = crypto.randomUUID()
    sessionStorage.setItem('sessionToken', token)
  }
  return token
}

function saveCurrentRoom(roomId) {
  if (roomId) {
    sessionStorage.setItem('currentRoomId', roomId)
  } else {
    sessionStorage.removeItem('currentRoomId')
  }
}

function getSavedRoom() {
  return sessionStorage.getItem('currentRoomId')
}

// Particle system
function createParticle(x, y, color) {
  const particle = document.createElement('div')
  particle.className = 'particle'
  particle.style.left = x + 'px'
  particle.style.top = y + 'px'
  particle.style.width = (Math.random() * 8 + 4) + 'px'
  particle.style.height = particle.style.width
  particle.style.background = color
  
  const angle = Math.random() * Math.PI * 2
  const distance = Math.random() * 100 + 50
  const tx = Math.cos(angle) * distance
  const ty = Math.sin(angle) * distance
  
  particle.style.animation = `particleFly 1s ease-out forwards`
  particle.style.setProperty('--tx', tx + 'px')
  particle.style.setProperty('--ty', ty + 'px')
  
  document.body.appendChild(particle)
  setTimeout(() => particle.remove(), 1000)
}

// Add particle animation to CSS dynamically
const style = document.createElement('style')
style.textContent = `
  @keyframes particleFly {
    0% { opacity: 1; transform: translate(0, 0) scale(1); }
    100% { opacity: 0; transform: translate(var(--tx), var(--ty)) scale(0); }
  }
`
document.head.appendChild(style)

function App() {
  const [view, setView] = useState('home') // home, lobby, game
  const [playerName, setPlayerName] = useState('')
  const [rooms, setRooms] = useState([])
  const [room, setRoom] = useState(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [error, setError] = useState(null)
  const [errorFading, setErrorFading] = useState(false)
  const [nameBounce, setNameBounce] = useState(false)
  const [countdown, setCountdown] = useState(null)
  const [sequence, setSequence] = useState([])
  const [memorizeTime, setMemorizeTime] = useState(0)
  const [input, setInput] = useState([])
  const [inputIndex, setInputIndex] = useState(0)
  const [cellStates, setCellStates] = useState([])
  const [gameComplete, setGameComplete] = useState(false)
  const [roundResults, setRoundResults] = useState(null)
  const [gameOver, setGameOver] = useState(null)
  
  const inputRef = useRef(null)
  const timerRef = useRef(null)
  const [timerDisplay, setTimerDisplay] = useState(0)

  const errorTimersRef = useRef({ fade: null, clear: null })
  const errorIdRef = useRef(0)

  const clearErrorTimers = useCallback(() => {
    if (errorTimersRef.current.fade) {
      clearTimeout(errorTimersRef.current.fade)
      errorTimersRef.current.fade = null
    }
    if (errorTimersRef.current.clear) {
      clearTimeout(errorTimersRef.current.clear)
      errorTimersRef.current.clear = null
    }
  }, [])

  const showError = useCallback((message, durationMs = 3000) => {
    const id = ++errorIdRef.current
    clearErrorTimers()
    setError(message)
    setErrorFading(false)

    const fadeMs = 250
    const fadeAt = Math.max(0, durationMs - fadeMs)

    errorTimersRef.current.fade = setTimeout(() => {
      if (errorIdRef.current !== id) return
      setErrorFading(true)
    }, fadeAt)

    errorTimersRef.current.clear = setTimeout(() => {
      if (errorIdRef.current !== id) return
      setError(null)
      setErrorFading(false)
    }, durationMs)
  }, [clearErrorTimers])

  const hideError = useCallback((fadeMs = 250) => {
    if (!error) return
    clearErrorTimers()
    const id = ++errorIdRef.current
    setErrorFading(true)
    errorTimersRef.current.clear = setTimeout(() => {
      if (errorIdRef.current !== id) return
      setError(null)
      setErrorFading(false)
    }, fadeMs)
  }, [clearErrorTimers, error])

  const triggerNameBounce = useCallback(() => {
    // Restart animation even if it's already active.
    setNameBounce(false)
    requestAnimationFrame(() => setNameBounce(true))
    setTimeout(() => setNameBounce(false), 500)
  }, [])

  // Clear the local name-required toast once the user starts typing a name.
  useEffect(() => {
    if (error === 'Please enter your name' && playerName.trim()) {
      hideError(200)
    }
  }, [playerName, error, hideError])

  // Cleanup timers
  useEffect(() => {
    return () => {
      clearErrorTimers()
    }
  }, [clearErrorTimers])

  // Check URL for room parameter OR try to rejoin previous room
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlRoomId = params.get('room')
    const savedRoomId = getSavedRoom()
    const sessionToken = getSessionToken()

    // If we have a saved room from this session, try to rejoin first
    if (savedRoomId) {
      socket.emit('rejoinRoom', { roomId: savedRoomId, sessionToken })
    } else if (urlRoomId) {
      // Otherwise check if URL has a room to join
      socket.emit('checkRoom', urlRoomId)
    }
  }, [])

  // Socket event listeners
  useEffect(() => {
    socket.on('roomList', (roomList) => {
      setRooms(roomList)
    })

    socket.on('roomJoined', (roomState) => {
      setRoom(roomState)
      setView('lobby')
      setGameComplete(false)
      setRoundResults(null)
      setGameOver(null)
      saveCurrentRoom(roomState.id)
      // Update URL with room ID
      window.history.pushState({}, '', `${window.location.pathname}?room=${roomState.id}`)
    })

    socket.on('roomUpdate', (roomState) => {
      setRoom(roomState)

      // If the server returns the room to the lobby, ensure the UI follows.
      if (roomState?.state === 'lobby') {
        setView('lobby')
        setCountdown(null)
        setSequence([])
        setMemorizeTime(0)
        setTimerDisplay(0)
        setInput([])
        setInputIndex(0)
        setCellStates([])
        setGameComplete(false)
        setRoundResults(null)
        setGameOver(null)

        if (timerRef.current) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
      }
    })

    socket.on('playerJoined', (roomState) => {
      setRoom(roomState)
    })

    socket.on('playerLeft', (roomState) => {
      setRoom(roomState)
    })

    socket.on('error', ({ message }) => {
      showError(message, 3000)
    })

    socket.on('gameStart', (roomState) => {
      setRoom(roomState)
      setView('game')
      setGameComplete(false)
      setRoundResults(null)
      setGameOver(null)
    })

    socket.on('countdown', (count) => {
      setCountdown(count)
    })

    socket.on('memorizeStart', ({ sequence: seq, memorizeTime: time, ...roomState }) => {
      setRoom(roomState)
      setCountdown(null)
      setSequence(seq)
      setMemorizeTime(time)
      setTimerDisplay(time)
      
      // Start timer countdown
      const startTime = Date.now()
      timerRef.current = setInterval(() => {
        const elapsed = (Date.now() - startTime) / 1000
        const remaining = Math.max(0, time - elapsed)
        setTimerDisplay(remaining)
      }, 100)
    })

    socket.on('inputStart', ({ sequence: seq, ...roomState }) => {
      setRoom(roomState)
      setSequence(seq) // Store sequence for local validation
      setInput([])
      setInputIndex(0)
      setCellStates(Array(roomState.sequenceLength).fill('empty'))
      setGameComplete(false)
      
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
      
      // Focus hidden input for mobile
      setTimeout(() => {
        if (inputRef.current) inputRef.current.focus()
      }, 100)
    })

    socket.on('playerInputUpdate', ({ playerId, input: playerInput, index }) => {
      setRoom(prev => {
        if (!prev) return prev
        return {
          ...prev,
          players: prev.players.map(p => 
            p.id === playerId ? { ...p, currentInput: playerInput } : p
          )
        }
      })
    })

    socket.on('playerComplete', ({ playerId, passed, score }) => {
      setRoom(prev => {
        if (!prev) return prev
        return {
          ...prev,
          players: prev.players.map(p => 
            p.id === playerId ? { ...p, completed: true, passed, score } : p
          )
        }
      })
    })

    socket.on('roundEnd', ({ results, correctSequence, ...roomState }) => {
      setRoom(roomState)
      setRoundResults({ ...results, correctSequence })
      setGameComplete(true)
    })

    socket.on('gameOver', ({ winner, ...roomState }) => {
      setRoom(roomState)
      setGameOver({ winner })
    })

    socket.on('roomExists', ({ exists, roomId, inProgress }) => {
      if (exists && !inProgress) {
        // Auto-join room from URL
        const name = localStorage.getItem('playerName') || `Player${Math.floor(Math.random() * 1000)}`
        setPlayerName(name)
        socket.emit('joinRoom', { roomId, playerName: name, sessionToken: getSessionToken() })
      }
    })

    socket.on('rejoinSuccess', ({ roomState, gameState, sequence: seq }) => {
      setRoom(roomState)
      setPlayerName(roomState.players.find(p => p.id === socket.id)?.name || '')
      saveCurrentRoom(roomState.id)
      window.history.pushState({}, '', `${window.location.pathname}?room=${roomState.id}`)

      // Restore game state based on where the game is
      if (gameState === 'lobby') {
        setView('lobby')
        setGameComplete(false)
        setRoundResults(null)
        setGameOver(null)
      } else if (gameState === 'gameover') {
        setView('game')
        setGameOver({ winner: null }) // Will be filled by gameOver event if needed
      } else {
        setView('game')
        setGameComplete(false)
        setRoundResults(null)
        setGameOver(null)
        if (seq && seq.length > 0) {
          setSequence(seq)
          if (gameState === 'input') {
            setCellStates(Array(roomState.sequenceLength).fill('empty'))
          }
        }
      }
    })

    socket.on('rejoinFailed', ({ reason }) => {
      console.log('Rejoin failed:', reason)
      saveCurrentRoom(null)
      // Try to join via URL param if present
      const params = new URLSearchParams(window.location.search)
      const urlRoomId = params.get('room')
      if (urlRoomId) {
        socket.emit('checkRoom', urlRoomId)
      }
    })

    socket.on('playerRejoined', (roomState) => {
      setRoom(roomState)
    })

    return () => {
      socket.off('roomList')
      socket.off('roomJoined')
      socket.off('roomUpdate')
      socket.off('playerJoined')
      socket.off('playerLeft')
      socket.off('error')
      socket.off('gameStart')
      socket.off('countdown')
      socket.off('memorizeStart')
      socket.off('inputStart')
      socket.off('playerInputUpdate')
      socket.off('playerComplete')
      socket.off('roundEnd')
      socket.off('gameOver')
      socket.off('roomExists')
      socket.off('rejoinSuccess')
      socket.off('rejoinFailed')
      socket.off('playerRejoined')
    }
  }, [])

  // Handle keyboard input
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Handle Enter/Space in lobby and results
      if (e.key === 'Enter' || e.key === ' ') {
        if (view === 'lobby' && room?.state === 'lobby') {
          e.preventDefault()
          socket.emit('toggleReady')
          return
        }
        if (view === 'game' && room?.state === 'results' && !gameOver) {
          e.preventDefault()
          socket.emit('readyNextRound')
          return
        }
        if (view === 'game' && gameOver) {
          e.preventDefault()
          socket.emit('returnToLobby')
          return
        }
      }

      // Game input
      if (view === 'game' && room?.state === 'input' && !gameComplete) {
        if (e.key >= '0' && e.key <= '9') {
          e.preventDefault()
          handleDigitInput(parseInt(e.key))
        } else if (e.key === 'Backspace') {
          e.preventDefault()
          handleBackspace()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [view, room, gameComplete, input, inputIndex, cellStates, gameOver])

  const handleDigitInput = useCallback((digit) => {
    if (gameComplete || inputIndex >= room.sequenceLength) return

    const newInput = [...input, digit]
    const newCellStates = [...cellStates]
    
    // Check if correct against stored sequence
    const isCorrect = digit === sequence[inputIndex]

    if (isCorrect) {
      newCellStates[inputIndex] = 'correct'
      
      // Create success particles
      const cells = document.querySelectorAll('.input-cell')
      if (cells[inputIndex]) {
        const rect = cells[inputIndex].getBoundingClientRect()
        const x = rect.left + rect.width / 2
        const y = rect.top + rect.height / 2
        for (let i = 0; i < 5; i++) {
          createParticle(x, y, '#10b981')
        }
      }
    } else {
      newCellStates[inputIndex] = 'wrong'
      
      // Create error particles
      const cells = document.querySelectorAll('.input-cell')
      if (cells[inputIndex]) {
        const rect = cells[inputIndex].getBoundingClientRect()
        const x = rect.left + rect.width / 2
        const y = rect.top + rect.height / 2
        for (let i = 0; i < 8; i++) {
          createParticle(x, y, '#ef4444')
        }
      }
      
      // Mark as failed
      setInput(newInput)
      setCellStates(newCellStates)
      setGameComplete(true)

      // Broadcast the last (wrong) digit so teammates can see what was typed.
      socket.emit('playerInput', { input: newInput, index: inputIndex })
      socket.emit('playerFailed')
      return
    }
    
    setInput(newInput)
    setCellStates(newCellStates)
    setInputIndex(inputIndex + 1)

    // Emit input to server
    socket.emit('playerInput', { input: newInput, index: inputIndex })
  }, [gameComplete, inputIndex, room, input, cellStates, sequence])

  const handleBackspace = useCallback(() => {
    if (inputIndex === 0) return

    const newInput = input.slice(0, -1)
    const newCellStates = [...cellStates]
    newCellStates[inputIndex - 1] = 'empty'

    setInput(newInput)
    setCellStates(newCellStates)
    setInputIndex(inputIndex - 1)

    socket.emit('playerInput', { input: newInput, index: inputIndex - 1 })
  }, [inputIndex, input, cellStates])

  // Mark cells as correct/wrong after round ends
  useEffect(() => {
    if (roundResults && roundResults.correctSequence) {
      const newCellStates = input.map((digit, i) => 
        digit === roundResults.correctSequence[i] ? 'correct' : 'wrong'
      )
      // Fill in remaining as wrong if incomplete
      while (newCellStates.length < room.sequenceLength) {
        newCellStates.push('wrong')
      }
      setCellStates(newCellStates)
    }
  }, [roundResults])

  const createRoom = (roomName, isPrivate, gameMode) => {
    if (!playerName.trim()) {
      showError('Please enter your name', 2000)
      triggerNameBounce()
      return
    }
    localStorage.setItem('playerName', playerName)
    socket.emit('createRoom', {
      name: roomName,
      isPrivate,
      gameMode,
      playerName,
      sessionToken: getSessionToken()
    })
    setShowCreateModal(false)
  }

  const joinRoom = (roomId) => {
    if (!playerName.trim()) {
      showError('Please enter your name', 2000)
      triggerNameBounce()
      return
    }
    localStorage.setItem('playerName', playerName)
    socket.emit('joinRoom', { roomId, playerName, sessionToken: getSessionToken() })
  }

  const leaveRoom = () => {
    socket.emit('leaveRoom')
    setRoom(null)
    setView('home')
    saveCurrentRoom(null)
    window.history.pushState({}, '', window.location.pathname)
  }

  const copyRoomLink = () => {
    const url = `${window.location.origin}${window.location.pathname}?room=${room.id}`
    navigator.clipboard.writeText(url)
  }

  // Render based on view
  if (view === 'home') {
    return (
      <>
        <div className="bg-grid" />
        <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />
        
        <div className="container">
          <h1 className="title">NUM:RECALL</h1>
          <p className="subtitle">Multiplayer Memory</p>

          <div style={{ marginBottom: '2rem', width: '100%', maxWidth: '300px' }}>
            <input
              type="text"
              className={`input-field ${nameBounce ? 'name-bounce' : ''}`}
              placeholder="Enter your name"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              maxLength={20}
            />
          </div>

          <div className="btn-group" style={{ marginBottom: '3rem' }}>
            <button className="btn" onClick={() => setShowCreateModal(true)}>
              CREATE ROOM
            </button>
          </div>

          <h2 style={{ fontSize: '1.2rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
            Public Rooms
          </h2>

          <div className="room-list">
            {rooms.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">🎮</div>
                <p>No public rooms available</p>
                <p style={{ fontSize: '0.85rem', marginTop: '0.5rem' }}>Create one to get started!</p>
              </div>
            ) : (
              rooms.map(r => (
                <div key={r.id} className="card room-card clickable" onClick={() => joinRoom(r.id)}>
                  <div className="room-info">
                    <h3>{r.name}</h3>
                    <div className="room-meta">
                      <span>👥 {r.playerCount}/{r.maxPlayers}</span>
                      <span className={`mode-badge ${r.gameMode}`}>
                        {r.gameMode}
                      </span>
                    </div>
                  </div>
                  <button className="btn small">JOIN</button>
                </div>
              ))
            )}
          </div>
        </div>

        {showCreateModal && (
          <CreateRoomModal
            onClose={() => setShowCreateModal(false)}
            onCreate={createRoom}
          />
        )}

        {error && <div className={`error-toast ${errorFading ? 'fade-out' : ''}`}>{error}</div>}
      </>
    )
  }

  if (view === 'lobby' && room) {
    const myPlayer = room.players.find(p => p.id === socket.id)
    const iAmHost = myPlayer?.isHost

    return (
      <>
        <div className="bg-grid" />
        <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

        <div className="container">
          <div className="lobby-container">
            <div className="lobby-header">
              <div>
                <h1 className="title small">{room.name}</h1>
                <div className="lobby-info">
                  {iAmHost ? (
                    <div className="mode-toggle" style={{ marginRight: '0.75rem' }}>
                      <button
                        className={`toggle-btn ${room.gameMode === 'versus' ? 'active' : ''}`}
                        onClick={() => socket.emit('setGameMode', { gameMode: 'versus' })}
                      >
                        ⚔️ Versus
                      </button>
                      <button
                        className={`toggle-btn ${room.gameMode === 'coop' ? 'active' : ''}`}
                        onClick={() => socket.emit('setGameMode', { gameMode: 'coop' })}
                      >
                        🤝 Co-op
                      </button>
                    </div>
                  ) : (
                    <span className={`mode-badge ${room.gameMode}`}>{room.gameMode}</span>
                  )}
                  <span className="room-code" onClick={copyRoomLink} style={{ cursor: 'pointer' }}>
                    🔗 {room.id}
                  </span>
                </div>
              </div>
              <button className="btn secondary small" onClick={leaveRoom}>LEAVE</button>
            </div>

            <div className="players-grid">
              {room.players.map(player => (
                <div 
                  key={player.id} 
                  className={`card player-card ${player.id === socket.id ? 'you' : ''} ${player.ready ? 'ready' : ''} ${player.disconnected ? 'disconnected' : ''}`}
                >
                  {player.isHost && <span className="host-badge">HOST</span>}
                  {player.disconnected && <span className="disconnected-badge">RECONNECTING</span>}
                  <div className="player-avatar">
                    {player.name[0].toUpperCase()}
                  </div>
                  <div className="player-name">
                    {player.name} {player.id === socket.id && '(You)'}
                  </div>
                  <div className={`player-status ${player.ready ? 'ready' : ''}`}>
                    {player.disconnected ? '⏳ Disconnected' : (player.ready ? '✓ Ready' : 'Not Ready')}
                  </div>
                </div>
              ))}
            </div>

            <div className="lobby-actions">
              <button 
                className={`btn ${room.players.find(p => p.id === socket.id)?.ready ? 'success' : ''}`}
                onClick={() => socket.emit('toggleReady')}
              >
                {room.players.find(p => p.id === socket.id)?.ready ? '✓ READY' : 'READY UP'}
              </button>
            </div>

            {room.players.length < 2 && (
              <p style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: '2rem' }}>
                Waiting for more players to join...
              </p>
            )}

            {room.players.length >= 2 && !room.players.every(p => p.ready) && (
              <p style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: '2rem' }}>
                Waiting for all players to ready up...
              </p>
            )}
          </div>
        </div>

        {error && <div className={`error-toast ${errorFading ? 'fade-out' : ''}`}>{error}</div>}
      </>
    )
  }

  if (view === 'game' && room) {
    const myPlayer = room.players.find(p => p.id === socket.id)
    const otherPlayers = room.players.filter(p => p.id !== socket.id)

    // Game Over Screen
    if (gameOver) {
      const sortedPlayers = [...room.players].sort((a, b) => b.score - a.score)
      
      return (
        <>
          <div className="bg-grid" />
          <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

          <div className="container">
            <div className="game-scene scene-enter">
              <div className={`result-icon ${gameOver.winner ? 'success' : 'fail'}`}>
                {gameOver.winner ? '🏆' : '💀'}
              </div>
              <h2 className={`result-title ${gameOver.winner ? 'success' : 'fail'}`}>
                {room.gameMode === 'coop' ? 'Game Over!' : (gameOver.winner ? `${gameOver.winner.name} Wins!` : 'Game Over!')}
              </h2>
              <p className="result-subtitle">
                {room.gameMode === 'coop' ? `Reached Level ${room.level}` : 'Final Standings'}
              </p>

              <div className="final-standings">
                {sortedPlayers.map((player, i) => (
                  <div key={player.id} className={`standing-row ${i === 0 && room.gameMode === 'versus' ? 'winner' : ''}`}>
                    <span className="standing-rank">#{i + 1}</span>
                    <div className="standing-info">
                      <div className="standing-name">
                        {player.name} {player.id === socket.id && '(You)'}
                      </div>
                      <div className="standing-stats">
                        {room.gameMode === 'versus' && `${player.deaths} deaths`}
                      </div>
                    </div>
                    <span className="standing-score">{player.score}</span>
                  </div>
                ))}
              </div>

              <button 
                className={`btn ${myPlayer?.ready ? 'success' : ''}`}
                onClick={() => socket.emit('returnToLobby')}
              >
                {myPlayer?.ready ? '✓ READY' : 'RETURN TO LOBBY'}
              </button>

              {!room.players.every(p => p.ready) && (
                <div className="waiting-indicator">
                  <span>Waiting for players</span>
                  <div className="waiting-dots">
                    <span className="waiting-dot" />
                    <span className="waiting-dot" />
                    <span className="waiting-dot" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )
    }

    // Results Screen
    if (room.state === 'results' && roundResults) {
      const myResult = roundResults.passed.find(p => p.id === socket.id) || 
                       roundResults.failed.find(p => p.id === socket.id)
      const iPassed = roundResults.passed.some(p => p.id === socket.id)
      
      return (
        <>
          <div className="bg-grid" />
          <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

          <div className="container">
            <div className="game-scene scene-enter results-container">
              {room.gameMode === 'coop' && (
                <div className="coop-lives">
                  {Array(room.maxCoopDeaths).fill(0).map((_, i) => (
                    <span key={i} className={`coop-heart ${i >= room.coopDeaths ? 'active' : ''}`}>
                      ❤️
                    </span>
                  ))}
                </div>
              )}

              <div className={`result-icon ${iPassed ? 'success' : 'fail'}`}>
                {iPassed ? '✓' : '✗'}
              </div>
              
              <h2 className={`result-title ${iPassed ? 'success' : 'fail'}`}>
                {iPassed ? 'Correct!' : 'Wrong!'}
              </h2>
              
              <p className="result-subtitle">
                {room.gameMode === 'coop' 
                  ? (roundResults.passed.length > 0 ? 'Team survives!' : 'Team loses a life!')
                  : `Level ${room.level} Complete`
                }
              </p>

              <div className="result-sequence">
                {roundResults.correctSequence.join(' ')}
              </div>

              <div className="players-results">
                {room.players.map(player => {
                  const passed = roundResults.passed.some(p => p.id === player.id)
                  return (
                    <div key={player.id} className={`player-result ${passed ? 'passed' : 'failed'}`}>
                      <div className="player-result-info">
                        <div className="player-mini-avatar">
                          {player.name[0].toUpperCase()}
                        </div>
                        <span>{player.name}</span>
                        {passed ? <span>✓</span> : <span>✗</span>}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                        {room.gameMode === 'versus' && (
                          <div className="deaths-display">
                            {Array(3).fill(0).map((_, i) => (
                              <span key={i} className={`death-skull ${i < player.deaths ? 'active' : ''}`}>💀</span>
                            ))}
                          </div>
                        )}
                        <span className="player-result-score">{player.score}</span>
                      </div>
                    </div>
                  )
                })}
              </div>

              <button 
                className={`btn ${myPlayer?.ready ? 'success' : ''}`}
                onClick={() => socket.emit('readyNextRound')}
              >
                {myPlayer?.ready ? '✓ READY' : 'NEXT ROUND'}
              </button>

              {!room.players.every(p => p.ready) && (
                <div className="waiting-indicator">
                  <span>Waiting for players</span>
                  <div className="waiting-dots">
                    <span className="waiting-dot" />
                    <span className="waiting-dot" />
                    <span className="waiting-dot" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )
    }

    // Countdown
    if (countdown !== null) {
      return (
        <>
          <div className="bg-grid" />
          <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

          <div className="container">
            <div className="game-scene scene-enter">
              <div className="level-info">
                <div className="level-badge">
                  <span>LEVEL</span>
                  <span>{room.level}</span>
                </div>
                <div className="level-title">{room.levelConfig?.title}</div>
                <div className="level-subtitle">Remember {room.levelConfig?.digits} digits</div>
              </div>

              {room.gameMode === 'coop' && (
                <div className="coop-lives" style={{ marginBottom: '2rem' }}>
                  {Array(room.maxCoopDeaths).fill(0).map((_, i) => (
                    <span key={i} className={`coop-heart ${i >= room.coopDeaths ? 'active' : ''}`}>
                      ❤️
                    </span>
                  ))}
                </div>
              )}

              <div className="countdown" key={countdown}>
                {countdown}
              </div>
            </div>
          </div>
        </>
      )
    }

    // Memorize Phase
    // NOTE: We keep `sequence` populated during input for local validation, so
    // the phase gate must be based on `room.state` rather than `sequence.length`.
    if (room.state === 'memorize') {
      return (
        <>
          <div className="bg-grid" />
          <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

          <div className="container">
            <div className="game-scene scene-enter">
              <div className="level-info">
                <div className="level-badge">
                  <span>LEVEL</span>
                  <span>{room.level}</span>
                </div>
              </div>

              <div className="memorize-label">MEMORIZE</div>

              <div className="number-display">
                {sequence.map((num, i) => (
                  <div 
                    key={i} 
                    className="number-cell reveal"
                    style={{ animationDelay: `${i * 0.1}s` }}
                  >
                    {num}
                  </div>
                ))}
              </div>

              <div className={`timer ${timerDisplay <= 1 ? 'warning' : ''}`}>
                {timerDisplay.toFixed(1)}
              </div>
            </div>
          </div>
        </>
      )
    }

    // Input Phase
    if (room.state === 'input') {
      return (
        <>
          <div className="bg-grid" />
          <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />

          <div className="container">
            <div className="game-scene scene-enter">
              <div className="level-info">
                <div className="level-badge">
                  <span>LEVEL</span>
                  <span>{room.level}</span>
                </div>
              </div>

              <div className="memorize-label">RECALL</div>

              <div className="number-display">
                {Array(room.sequenceLength).fill(0).map((_, i) => (
                  <div 
                    key={i} 
                    className={`input-cell ${i === inputIndex && !gameComplete ? 'current' : ''} ${cellStates[i] || ''}`}
                  >
                    {input[i] !== undefined ? input[i] : ''}
                  </div>
                ))}
              </div>

              <input
                ref={inputRef}
                type="text"
                className="hidden-input"
                inputMode="numeric"
                autoComplete="off"
              />

              <div className="players-status">
                {room.players.map(player => (
                  <div 
                    key={player.id}
                    className={`player-status-card ${player.id === socket.id ? 'you' : ''} ${player.completed ? (player.passed ? 'completed' : 'failed') : ''}`}
                  >
                    <div className="player-mini-avatar">
                      {player.name[0].toUpperCase()}
                    </div>
                    <span style={{ fontSize: '0.85rem' }}>{player.name}</span>

                    {room.gameMode === 'coop' && player.id !== socket.id && (
                      <div className="coop-typing-preview" aria-label={`${player.name} typing`}>
                        {Array(room.sequenceLength).fill(0).map((_, i) => (
                          <span key={i} className="coop-typing-digit">
                            {player.currentInput?.[i] !== undefined ? player.currentInput[i] : '•'}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="player-progress">
                      {Array(room.sequenceLength).fill(0).map((_, i) => {
                        let dotClass = 'progress-dot'
                        if (player.id === socket.id) {
                          const visibleCount = gameComplete ? Math.min(inputIndex + 1, room.sequenceLength) : inputIndex
                          if (i < visibleCount) {
                            dotClass += cellStates[i] === 'correct' ? ' correct' : cellStates[i] === 'wrong' ? ' wrong' : ' filled'
                          }
                        } else {
                          const otherLen = player.currentInput?.length || 0
                          if (i < otherLen) {
                            dotClass += ' filled'
                          }

                          if (player.completed) {
                            if (player.passed) {
                              dotClass += ' correct'
                            } else {
                              // Only mark the last entered digit as wrong (the failure point).
                              const wrongIndex = Math.max(0, otherLen - 1)
                              if (i === wrongIndex) dotClass += ' wrong'
                            }
                          }
                        }
                        return <span key={i} className={dotClass} />
                      })}
                    </div>
                    {player.completed && (
                      <span style={{ marginLeft: '0.5rem' }}>
                        {player.passed ? '✓' : '✗'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )
    }

    // Default loading state
    return (
      <>
        <div className="bg-grid" />
        <div className="bg-glow" style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />
        <div className="container">
          <div className="waiting-indicator">
            <span>Loading</span>
            <div className="waiting-dots">
              <span className="waiting-dot" />
              <span className="waiting-dot" />
              <span className="waiting-dot" />
            </div>
          </div>
        </div>
      </>
    )
  }

  return null
}

// Create Room Modal Component
function CreateRoomModal({ onClose, onCreate }) {
  const [roomName, setRoomName] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [gameMode, setGameMode] = useState('versus')

  const handleSubmit = (e) => {
    e.preventDefault()
    onCreate(roomName || 'Game Room', isPrivate, gameMode)
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>Create Room</h2>
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label>Room Name</label>
            <input
              type="text"
              className="input-field"
              placeholder="My Game Room"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              maxLength={30}
            />
          </div>

          <div className="form-group">
            <label>Visibility</label>
            <div className="toggle-group">
              <button
                type="button"
                className={`toggle-btn ${!isPrivate ? 'active' : ''}`}
                onClick={() => setIsPrivate(false)}
              >
                🌐 Public
              </button>
              <button
                type="button"
                className={`toggle-btn ${isPrivate ? 'active' : ''}`}
                onClick={() => setIsPrivate(true)}
              >
                🔒 Private
              </button>
            </div>
          </div>

          <div className="form-group">
            <label>Game Mode</label>
            <div className="toggle-group">
              <button
                type="button"
                className={`toggle-btn ${gameMode === 'versus' ? 'active' : ''}`}
                onClick={() => setGameMode('versus')}
              >
                ⚔️ Versus
              </button>
              <button
                type="button"
                className={`toggle-btn ${gameMode === 'coop' ? 'active' : ''}`}
                onClick={() => setGameMode('coop')}
              >
                🤝 Co-op
              </button>
            </div>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.5rem' }}>
              {gameMode === 'versus' 
                ? 'First to 3 deaths loses. Highest score wins!'
                : 'Work together! Only fails if everyone misses.'}
            </p>
          </div>

          <div className="btn-group" style={{ marginTop: '1.5rem' }}>
            <button type="button" className="btn secondary" onClick={onClose}>
              CANCEL
            </button>
            <button type="submit" className="btn">
              CREATE
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default App
