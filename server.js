const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const PORT = process.env.PORT || 3000;
const MAX_UPLOAD_MB = parseInt(process.env.MAX_UPLOAD_MB || '5', 10);
const ADMIN_USERNAMES = (process.env.ADMIN_USERNAMES || '').split(',').map(s => s.trim()).filter(Boolean);

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(helmet({
  contentSecurityPolicy: false,
}));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

// === static uploads
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);
app.use('/uploads', express.static(uploadsDir, { maxAge: '7d' }));

// === Database (SQLite + FTS) ===
const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    avatar_url TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    room TEXT NOT NULL DEFAULT 'global',
    type TEXT NOT NULL DEFAULT 'text',            -- 'text' | 'image' | 'file'
    file_url TEXT,                                -- '/uploads/xyz.ext'
    file_name TEXT,
    file_mime TEXT,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS reactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(message_id, user_id, emoji)
  );
  CREATE TABLE IF NOT EXISTS pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    by_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(room, message_id)
  );
  CREATE TABLE IF NOT EXISTS room_reads (
    user_id INTEGER NOT NULL,
    room TEXT NOT NULL,
    last_msg_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, room)
  );
`);

// FTS for search
try {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id');`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
  END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
  END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.id, old.text);
    INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
  END;`);
} catch (e) {
  console.warn('FTS5 not available:', e.message);
}

// utilities
function issueToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}
function canonicalDm(u1, u2) {
  const a = String(u1); const b = String(u2);
  return 'dm:' + [a, b].sort().join('|');
}
function isImage(mime, name='') {
  return /^image\\/(png|jpe?g|gif|webp)$/i.test(mime) || /\\.(png|jpe?g|gif|webp)$/i.test(name);
}
function canModerate(actor, targetUserId) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  return actor.id === targetUserId;
}

// rate limiting
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100 });
app.use('/api/register', authLimiter);
app.use('/api/login', authLimiter);

// file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const safe = (file.originalname || 'file').replace(/[\\s]+/g, '_').replace(/[^a-zA-Z0-9_\\.-]/g, '');
    const stamp = Date.now() + '-' + Math.random().toString(36).slice(2);
    const name = `${stamp}-${safe}`.slice(0, 100);
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
});

// auth middleware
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

// === Auth API ===
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'username must be 3-20 letters/numbers/_' });
  if (password.length < 6) return res.status(400).json({ error: 'password too short' });

  try {
    const exists = db.prepare('SELECT COUNT(1) AS c FROM users').get().c;
    const role = (exists === 0 || ADMIN_USERNAMES.includes(username)) ? 'admin' : 'user';
    const hash = await bcrypt.hash(password, 10);
    const stmt = db.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)');
    const info = stmt.run(username, hash, role, new Date().toISOString());
    const user = { id: info.lastInsertRowid, username, role };
    const token = issueToken(user);
    res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
    res.json({ id: user.id, username: user.username, role });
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
  // ensure admin role for configured usernames
  if (ADMIN_USERNAMES.includes(row.username) && row.role !== 'admin') {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run('admin', row.id);
    row.role = 'admin';
  }
  const token = issueToken({ id: row.id, username: row.username, role: row.role });
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
  res.json({ id: row.id, username: row.username, role: row.role });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT id, username, role, avatar_url FROM users WHERE id = ?').get(req.user.id);
  res.json(row);
});

// avatar upload
app.post('/api/me/avatar', authMiddleware, upload.single('avatar'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  const mime = req.file.mimetype;
  if (!isImage(mime, req.file.originalname)) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'only image files are allowed' });
  }
  const url = '/uploads/' + req.file.filename;
  db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(url, req.user.id);
  res.json({ avatar_url: url });
});

// messages fetch with pagination
app.get('/api/messages', authMiddleware, (req, res) => {
  const room = (req.query.room || 'global').toString();
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const beforeId = parseInt(req.query.before_id) || null;
  let rows;
  if (beforeId) {
    rows = db.prepare(`
      SELECT m.id, m.text, m.room, m.type, m.file_url, m.file_name, m.file_mime, m.created_at, m.edited_at,
             u.username, u.avatar_url,
             (SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id)) FROM reactions r WHERE r.message_id = m.id) AS reactions
      FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.room = ? AND m.id < ?
      ORDER BY m.id DESC
      LIMIT ?
    `).all(room, beforeId, limit).reverse();
  } else {
    rows = db.prepare(`
      SELECT m.id, m.text, m.room, m.type, m.file_url, m.file_name, m.file_mime, m.created_at, m.edited_at,
             u.username, u.avatar_url,
             (SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id)) FROM reactions r WHERE r.message_id = m.id) AS reactions
      FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.room = ?
      ORDER BY m.id DESC
      LIMIT ?
    `).all(room, limit).reverse();
  }
  res.json(rows.map(r => ({...r, reactions: r.reactions ? JSON.parse(r.reactions) : [] })));
});

// search (FTS)
app.get('/api/search', authMiddleware, (req, res) => {
  const room = (req.query.room || 'global').toString();
  const q = (req.query.q || '').toString().trim();
  if (!q) return res.json([]);
  try {
    const rows = db.prepare(`
      SELECT m.id, m.text, m.room, m.created_at, u.username
      FROM messages_fts f
      JOIN messages m ON m.id = f.rowid
      JOIN users u ON u.id = m.user_id
      WHERE m.room = ? AND messages_fts MATCH ?
      ORDER BY m.id DESC LIMIT 50
    `).all(room, q);
    res.json(rows.reverse());
  } catch (e) {
    res.status(400).json({ error: 'FTS not available or bad query' });
  }
});

// pins
app.get('/api/pins', authMiddleware, (req, res) => {
  const room = (req.query.room || 'global').toString();
  const rows = db.prepare(`
    SELECT p.id, p.message_id, p.created_at, u.username AS pinned_by, m.text, m.type, m.file_url
    FROM pins p
    JOIN users u ON u.id = p.by_user_id
    JOIN messages m ON m.id = p.message_id
    WHERE p.room = ?
    ORDER BY p.id DESC LIMIT 20
  `).all(room);
  res.json(rows);
});

// upload attachments
app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  const url = '/uploads/' + req.file.filename;
  res.json({ url, name: req.file.originalname, mime: req.file.mimetype });
});

// === Socket.IO with cookie token auth + rooms/DM ===
const roomMembers = new Map(); // room -> Set(usernames)

io.use((socket, next) => {
  try {
    const cookie = socket.handshake.headers.cookie || '';
    const token = cookie.split(';').map(s => s.trim()).find(s => s.startsWith('token='))?.split('=')[1];
    if (!token) return next(new Error('No token'));
    const payload = jwt.verify(token, JWT_SECRET);
    socket.user = payload; // { id, username, role }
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
    // mark room read baseline
    const last = db.prepare('SELECT id FROM messages WHERE room = ? ORDER BY id DESC LIMIT 1').get(room);
    if (last) db.prepare('INSERT INTO room_reads (user_id, room, last_msg_id) VALUES (?, ?, ?) ON CONFLICT(user_id, room) DO UPDATE SET last_msg_id=excluded.last_msg_id').run(socket.user.id, room, last.id);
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

  // typing indicator
  socket.on('typing', (state) => {
    socket.to(currentRoom).emit('typing', { username: socket.user.username, state: !!state });
  });

  // send message (text or attachment)
  socket.on('chat:send', (payload) => {
    const now = new Date().toISOString();
    let type = 'text', text = '', file_url = null, file_name = null, file_mime = null;
    if (typeof payload === 'string') {
      text = payload;
    } else if (payload && typeof payload === 'object') {
      type = payload.type || 'text';
      text = String(payload.text || '');
      if (type === 'image' || type === 'file') {
        file_url = String(payload.file_url || '');
        file_name = payload.file_name ? String(payload.file_name) : null;
        file_mime = payload.file_mime ? String(payload.file_mime) : null;
        if (!file_url) return;
      }
    }
    const trimmed = text.trim();
    if (type === 'text' && !trimmed) return;
    const limited = trimmed.slice(0, 1000);

    const info = db.prepare('INSERT INTO messages (user_id, text, room, type, file_url, file_name, file_mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(socket.user.id, limited, currentRoom, type, file_url, file_name, file_mime, now);
    const baseMsg = {
      id: info.lastInsertRowid, text: limited, room: currentRoom, type,
      file_url, file_name, file_mime, created_at: now, edited_at: null,
      username: socket.user.username
    };
    io.to(currentRoom).emit('chat:new', { ...baseMsg, reactions: [] });
  });

  // edit & delete
  socket.on('chat:edit', ({ id, text }) => {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    if (!msg) return;
    if (!canModerate(socket.user, msg.user_id)) return;
    const limited = String(text || '').slice(0, 1000);
    db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?').run(limited, new Date().toISOString(), id);
    io.to(currentRoom).emit('chat:edited', { id, text: limited, edited_at: new Date().toISOString() });
  });

  socket.on('chat:delete', ({ id }) => {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    if (!msg) return;
    if (!canModerate(socket.user, msg.user_id)) return;
    db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    db.prepare('DELETE FROM reactions WHERE message_id = ?').run(id);
    io.to(currentRoom).emit('chat:deleted', { id });
  });

  // reactions
  socket.on('react:add', ({ message_id, emoji }) => {
    const e = String(emoji || '').slice(0, 10);
    if (!e) return;
    try {
      db.prepare('INSERT OR IGNORE INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
        .run(message_id, socket.user.id, e, new Date().toISOString());
      io.to(currentRoom).emit('react:sync', { message_id, reactions: getReactions(message_id) });
    } catch {}
  });
  socket.on('react:remove', ({ message_id, emoji }) => {
    const e = String(emoji || '').slice(0, 10);
    db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
      .run(message_id, socket.user.id, e);
    io.to(currentRoom).emit('react:sync', { message_id, reactions: getReactions(message_id) });
  });
  function getReactions(messageId) {
    const rows = db.prepare('SELECT emoji, user_id FROM reactions WHERE message_id = ?').all(messageId);
    return rows;
  }

  // pin / unpin (admins or author)
  socket.on('pin', ({ message_id }) => {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(message_id);
    if (!msg) return;
    if (!canModerate(socket.user, msg.user_id)) return;
    try {
      db.prepare('INSERT INTO pins (room, message_id, by_user_id, created_at) VALUES (?, ?, ?, ?)')
        .run(msg.room, message_id, socket.user.id, new Date().toISOString());
      io.to(msg.room).emit('pins:update');
    } catch {}
  });
  socket.on('unpin', ({ message_id }) => {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(message_id);
    if (!msg) return;
    if (!canModerate(socket.user, msg.user_id)) return;
    db.prepare('DELETE FROM pins WHERE room = ? AND message_id = ?').run(msg.room, message_id);
    io.to(msg.room).emit('pins:update');
  });

  // mark room read
  socket.on('room:read', ({ last_msg_id }) => {
    const id = parseInt(last_msg_id);
    if (!Number.isFinite(id)) return;
    db.prepare('INSERT INTO room_reads (user_id, room, last_msg_id) VALUES (?, ?, ?) ON CONFLICT(user_id, room) DO UPDATE SET last_msg_id = MAX(room_reads.last_msg_id, excluded.last_msg_id)')
      .run(socket.user.id, currentRoom, id);
  });

  socket.on('disconnect', () => {
    updateMembers(currentRoom, socket.user.username, false);
    emitMembers(currentRoom);
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
