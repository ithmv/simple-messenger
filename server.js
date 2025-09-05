
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const Database = require('better-sqlite3');
const path = require('path');

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// === Database (SQLite) ===
const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    room TEXT NOT NULL DEFAULT 'global',
    created_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
`);

function issueToken(user) {
  return jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
}
function canonicalDm(u1, u2) {
  const a = String(u1); const b = String(u2);
  return 'dm:' + [a, b].sort().join('|');
}

function authMiddleware(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// === Auth API (unchanged) ===
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'username must be 3-20 letters/numbers/_' });
  if (password.length < 6) return res.status(400).json({ error: 'password too short' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const stmt = db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)');
    const info = stmt.run(username, hash, new Date().toISOString());
    const user = { id: info.lastInsertRowid, username };
    const token = issueToken(user);
    res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
    res.json({ id: user.id, username: user.username });
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'username taken' });
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!row) return res.status(401).json({ error: 'Invalid credentials' });
  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
  const token = issueToken({ id: row.id, username: row.username });
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
  res.json({ id: row.id, username: row.username });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', authMiddleware, (req, res) => {
  res.json({ id: req.user.id, username: req.user.username });
});

// Messages filtered by room
app.get('/api/messages', authMiddleware, (req, res) => {
  const room = (req.query.room || 'global').toString();
  const limit = Math.min(parseInt(req.query.limit) || 100, 300);
  const rows = db.prepare(`
    SELECT m.id, m.text, m.room, m.created_at, u.username
    FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.room = ?
    ORDER BY m.id DESC
    LIMIT ?
  `).all(room, limit).reverse();
  res.json(rows);
});

app.get('/api/users', authMiddleware, (req, res) => {
  const rows = db.prepare('SELECT id, username FROM users ORDER BY username ASC').all();
  res.json(rows);
});

// === Socket.IO with cookie token auth ===
const roomMembers = new Map(); // room -> Set(usernames)

io.use((socket, next) => {
  try {
    const cookie = socket.handshake.headers.cookie || '';
    const token = cookie.split(';').map(s => s.trim()).find(s => s.startsWith('token='))?.split('=')[1];
    if (!token) return next(new Error('No token'));
    const payload = jwt.verify(token, JWT_SECRET);
    socket.user = payload; // { id, username }
    next();
  } catch {
    next(new Error('Auth error'));
  }
});

io.on('connection', (socket) => {
  let currentRoom = 'global';
  joinRoom('global');

  function joinRoom(room) {
    if (currentRoom) {
      socket.leave(currentRoom);
      updateMembers(currentRoom, socket.user.username, false);
    }
    currentRoom = room;
    socket.join(room);
    updateMembers(room, socket.user.username, true);
    emitMembers(room);
  }

  function updateMembers(room, username, add) {
    const set = roomMembers.get(room) || new Set();
    if (add) set.add(username); else set.delete(username);
    roomMembers.set(room, set);
  }

  function emitMembers(room) {
    const users = Array.from(roomMembers.get(room) || []);
    io.to(room).emit('room:members', { room, users });
  }

  socket.on('room:join', (room) => {
    if (typeof room !== 'string') return;
    const r = room.trim() || 'global';
    if (r.startsWith('dm:')) return;
    joinRoom(r);
  });

  socket.on('dm:open', (otherUsername) => {
    if (typeof otherUsername !== 'string') return;
    const room = canonicalDm(socket.user.username, otherUsername.trim());
    joinRoom(room);
  });

  socket.on('chat:send', (payload) => {
    const text = (typeof payload === 'string') ? payload : payload?.text;
    if (typeof text !== 'string') return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const limited = trimmed.slice(0, 1000);
    const now = new Date().toISOString();
    const info = db.prepare('INSERT INTO messages (user_id, text, room, created_at) VALUES (?, ?, ?, ?)')
      .run(socket.user.id, limited, currentRoom, now);
    const message = { id: info.lastInsertRowid, text: limited, room: currentRoom, created_at: now, username: socket.user.username };
    io.to(currentRoom).emit('chat:new', message);
  });

  socket.on('disconnect', () => {
    updateMembers(currentRoom, socket.user.username, false);
    emitMembers(currentRoom);
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
