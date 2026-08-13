# NUM:RECALL Multiplayer

A multiplayer number sequence memory game built with React and Socket.io.

## Features

- **Multiplayer**: Play with friends in real-time
- **Two Game Modes**:
  - **Versus**: First to 3 deaths loses, highest score wins
  - **Co-op**: Work together, only fails if everyone misses the sequence
- **Public/Private Rooms**: Create public rooms visible to everyone or private rooms shared via link
- **Ready-up System**: Players must ready up between rounds
- **Same Sequences**: All players get the same number sequence for fair competition
- **Progressive Difficulty**: Sequences get longer as levels increase

## Setup

### Install Dependencies

```bash
# Install server dependencies
npm install

# Install client dependencies
cd client && npm install
```

### Run Development

```bash
# From root directory - runs both server and client
npm run dev
```

Or run separately:

```bash
# Terminal 1 - Server
npm start

# Terminal 2 - Client
cd client && npm run dev
```

### Build for Production

```bash
npm run build
npm start
```

## How to Play

1. Enter your name on the home screen
2. Create a room or join an existing public room
3. Wait for other players and ready up
4. Memorize the number sequence shown
5. Type it back from memory
6. First to 3 deaths loses (Versus) or survive together (Co-op)

## Controls

- **0-9**: Enter digits
- **Backspace**: Delete last digit
- **Enter/Space**: Ready up / Continue

## Private Rooms

Private rooms don't appear in the public list but can be joined via direct link:
`http://localhost:5173?room=ROOM_ID`
