// Helpers
async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const msg = data?.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return res.json();
}

function $(sel) { return document.querySelector(sel); }
function el(tag, className) { const e = document.createElement(tag); if (className) e.className = className; return e; }
function escapeText(s) { const div = document.createElement('div'); div.textContent = s; return div.innerHTML; }

// UI elements
const authSection = $('#auth');
const chatSection = $('#chat');
const meName = $('#me-name');
const messagesList = $('#messages');
const msgForm = $('#message-form');
const msgInput = $('#message-input');

const tabLogin = $('#tab-login');
const tabRegister = $('#tab-register');
const loginForm = $('#login-form');
const registerForm = $('#register-form');
const loginError = $('#login-error');
const registerError = $('#register-error');
const logoutBtn = $('#logout-btn');

let socket = null;

function switchTab(tab) {
  if (tab === 'login') {
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    loginForm.classList.add('visible');
    registerForm.classList.remove('visible');
  } else {
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    registerForm.classList.add('visible');
    loginForm.classList.remove('visible');
  }
}

tabLogin.addEventListener('click', () => switchTab('login'));
tabRegister.addEventListener('click', () => switchTab('register'));

function showAuth() {
  chatSection.classList.add('hidden');
  authSection.classList.remove('hidden');
}

function showChat(username) {
  meName.textContent = username;
  authSection.classList.add('hidden');
  chatSection.classList.remove('hidden');
}

function renderMessage({ username, text, created_at }) {
  const li = el('li', 'message');
  const header = el('div', 'message-header');
  const name = el('strong');
  name.textContent = username;
  const time = el('span', 'time');
  time.textContent = new Date(created_at).toLocaleTimeString();
  header.appendChild(name);
  header.appendChild(time);

  const body = el('div', 'message-body');
  body.innerHTML = escapeText(text);

  li.appendChild(header);
  li.appendChild(body);
  messagesList.appendChild(li);
}

function scrollToBottom() {
  messagesList.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

async function loadMessages() {
  messagesList.innerHTML = '';
  const messages = await api('/api/messages?limit=50');
  messages.forEach(renderMessage);
  scrollToBottom();
}

function connectSocket() {
  socket = io({ withCredentials: true });

  socket.on('connect', () => {
    msgInput.disabled = false;
  });

  socket.on('chat:new', (msg) => {
    renderMessage(msg);
    scrollToBottom();
  });

  socket.on('disconnect', () => {
    msgInput.disabled = true;
  });
}

// Forms
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.textContent = '';
  const fd = new FormData(loginForm);
  const username = fd.get('username').toString().trim();
  const password = fd.get('password').toString();
  try {
    const me = await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    showChat(me.username);
    await loadMessages();
    connectSocket();
  } catch (err) {
    loginError.textContent = err.message;
  }
});

registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  registerError.textContent = '';
  const fd = new FormData(registerForm);
  const username = fd.get('username').toString().trim();
  const password = fd.get('password').toString();
  try {
    const me = await api('/api/register', { method: 'POST', body: JSON.stringify({ username, password }) });
    showChat(me.username);
    await loadMessages();
    connectSocket();
  } catch (err) {
    registerError.textContent = err.message;
  }
});

msgForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = msgInput.value.trim();
  if (!text || !socket) return;
  socket.emit('chat:send', text);
  msgInput.value = '';
});

logoutBtn.addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } finally {
    if (socket) { socket.disconnect(); socket = null; }
    showAuth();
  }
});

// Init
(async function init() {
  try {
    const me = await api('/api/me');
    showChat(me.username);
    await loadMessages();
    connectSocket();
  } catch {
    showAuth();
  }
})();


// Rooms & DM additions
const roomNameEl = document.querySelector('#room-name');
const roomInput = document.querySelector('#room-input');
const joinRoomBtn = document.querySelector('#join-room');
const dmSelect = document.querySelector('#dm-select');
const openDmBtn = document.querySelector('#open-dm');
const membersList = document.querySelector('#members');

async function loadUsers() {
  const users = await api('/api/users');
  dmSelect.innerHTML = '';
  for (const u of users) {
    const opt = document.createElement('option');
    opt.value = u.username; opt.textContent = u.username;
    dmSelect.appendChild(opt);
  }
}

function setRoomUI(room) { roomNameEl.textContent = room; membersList.innerHTML=''; messagesList.innerHTML=''; }

joinRoomBtn?.addEventListener('click', async () => {
  const room = (roomInput.value || 'global').trim();
  socket.emit('room:join', room);
  setRoomUI(room);
  const msgs = await api(`/api/messages?room=${encodeURIComponent(room)}&limit=100`);
  msgs.forEach(renderMessage); scrollToBottom();
});

openDmBtn?.addEventListener('click', async () => {
  const other = dmSelect.value;
  if (!other) return;
  socket.emit('dm:open', other);
  const dmRoom = 'dm:' + [meName.textContent, other].sort().join('|');
  setRoomUI(dmRoom);
  const msgs = await api(`/api/messages?room=${encodeURIComponent(dmRoom)}&limit=100`);
  msgs.forEach(renderMessage); scrollToBottom();
});

socket?.on('room:members', ({ room, users }) => {
  membersList.innerHTML = '';
  users.forEach(u => {
    const li = document.createElement('li');
    li.textContent = u; membersList.appendChild(li);
  });
});

// Load users after auth success hooks
