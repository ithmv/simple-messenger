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


// ========== Extras v4 ==========
const searchInput = document.querySelector('#search-input');
const searchBtn = document.querySelector('#search-btn');
const loadMoreBtn = document.querySelector('#load-more');
const pinsBox = document.querySelector('#pins');
const showPinsBtn = document.querySelector('#show-pins');
const typingBox = document.querySelector('#typing');
const fileInput = document.querySelector('#file-input');
const attachBtn = document.querySelector('#attach-btn');
const avatarInput = document.querySelector('#avatar-input');

let earliestId = null;
let typingUsers = new Set();

function linkify(text) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  return escapeText(text).replace(urlRegex, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
}

// override renderMessage to include avatar, attachments, reactions, edit/delete/pin
const __renderMessageBase = renderMessage;
renderMessage = function(msg) {
  const li = el('li', 'message msg');
  li.dataset.id = String(msg.id);
  const header = el('div', 'message-header');
  const name = el('strong'); name.textContent = msg.username;
  const time = el('span', 'time'); time.textContent = new Date(msg.created_at).toLocaleTimeString();
  header.appendChild(name);
  header.appendChild(time);
  if (msg.edited_at) {
    const em = el('span', 'edit-mark'); em.textContent = '(изменено)';
    header.appendChild(em);
  }
  // actions
  const actions = el('div', 'react-btns');
  ['👍','❤️','😂','🔥','😮'].forEach(emoji => {
    const b = el('button', 'react-pill'); b.type='button'; b.textContent = emoji;
    b.addEventListener('click', ()=> socket.emit('react:add', { message_id: msg.id, emoji }));
    actions.appendChild(b);
  });
  const pinBtn = el('button', 'react-pill'); pinBtn.textContent = '📌'; pinBtn.addEventListener('click', () => socket.emit('pin', { message_id: msg.id }));
  actions.appendChild(pinBtn);
  const editBtn = el('button', 'react-pill'); editBtn.textContent = '✏️'; editBtn.addEventListener('click', () => startEditMessage(msg));
  actions.appendChild(editBtn);
  const delBtn = el('button', 'react-pill'); delBtn.textContent = '🗑'; delBtn.addEventListener('click', () => socket.emit('chat:delete', { id: msg.id }));
  actions.appendChild(delBtn);
  header.appendChild(actions);

  const body = el('div', 'message-body');
  if (msg.type === 'image' && msg.file_url) {
    const imgWrap = el('div', 'attachment');
    const a = el('a'); a.href = msg.file_url; a.target = '_blank'; a.rel='noopener noreferrer';
    const img = el('img'); img.src = msg.file_url;
    a.appendChild(img); imgWrap.appendChild(a); body.appendChild(imgWrap);
    if (msg.text) { const t = el('div'); t.innerHTML = linkify(msg.text); body.appendChild(t); }
  } else if (msg.type === 'file' && msg.file_url) {
    const fileWrap = el('div', 'attachment');
    const a = el('a'); a.href = msg.file_url; a.target = '_blank'; a.textContent = msg.file_name || 'файл'; 
    fileWrap.appendChild(a); body.appendChild(fileWrap);
    if (msg.text) { const t = el('div'); t.innerHTML = linkify(msg.text); body.appendChild(t); }
  } else {
    body.innerHTML = linkify(msg.text || '');
  }

  // reactions display
  const reacts = el('div', 'reactions');
  const counts = {};
  (msg.reactions || []).forEach(r => { counts[r.emoji] = (counts[r.emoji]||0)+1; });
  Object.entries(counts).forEach(([emoji, count]) => {
    const pill = el('span', 'react-pill'); pill.textContent = `${emoji} ${count}`;
    pill.addEventListener('click', () => socket.emit('react:remove', { message_id: msg.id, emoji }));
    reacts.appendChild(pill);
  });

  li.appendChild(header);
  li.appendChild(body);
  li.appendChild(reacts);
  messagesList.appendChild(li);
  earliestId = earliestId ?? msg.id;
};

function startEditMessage(msg) {
  const li = messagesList.querySelector(`[data-id="${msg.id}"]`);
  if (!li) return;
  const body = li.querySelector('.message-body');
  const original = body.textContent;
  const ta = document.createElement('textarea'); ta.value = original; ta.rows = 2; ta.style.width='100%';
  body.innerHTML=''; body.appendChild(ta);
  const save = el('button','react-pill'); save.textContent='Сохранить';
  const cancel = el('button','react-pill'); cancel.textContent='Отмена';
  const row = el('div'); row.style.display='flex'; row.style.gap='6px'; row.appendChild(save); row.appendChild(cancel);
  body.appendChild(row);
  save.addEventListener('click', ()=>{
    socket.emit('chat:edit', { id: msg.id, text: ta.value });
  });
  cancel.addEventListener('click', ()=>{
    body.innerHTML = linkify(original);
  });
}

// typing indicator
msgInput.addEventListener('input', () => {
  if (!socket) return;
  socket.emit('typing', msgInput.value.length > 0);
});
socket.on('typing', ({ username, state }) => {
  if (state) typingUsers.add(username); else typingUsers.delete(username);
  typingBox.textContent = typingUsers.size ? `${Array.from(typingUsers).join(', ')} печатает...` : '';
  typingBox.classList.toggle('hidden', typingUsers.size === 0);
});

// pagination
loadMoreBtn?.addEventListener('click', async () => {
  const room = roomNameEl.textContent;
  const cursor = messagesList.firstElementChild?.dataset.id;
  const before_id = cursor || earliestId;
  const older = await api(`/api/messages?room=${encodeURIComponent(room)}&limit=50&before_id=${encodeURIComponent(before_id)}`);
  const prevScroll = messagesList.scrollHeight;
  const fr = document.createDocumentFragment();
  older.forEach(m => {
    const li = el('li'); // temp mount
    // reuse renderMessage by injecting then moving
    renderMessage(m);
  });
  // keep position by restoring scroll offset
  messagesList.scrollTop = messagesList.scrollHeight - prevScroll;
});

// search
searchBtn?.addEventListener('click', async () => {
  const q = (searchInput.value||'').trim();
  if (!q) return;
  const room = roomNameEl.textContent;
  const res = await api(`/api/search?room=${encodeURIComponent(room)}&q=${encodeURIComponent(q)}`);
  alert(`Найдено сообщений: ${res.length}`);
});

// pins
async function refreshPins() {
  const room = roomNameEl.textContent;
  const pins = await api(`/api/pins?room=${encodeURIComponent(room)}`);
  pinsBox.innerHTML='';
  pins.forEach(p => {
    const d = el('div','pin');
    d.innerHTML = p.type==='image' && p.file_url
      ? `<div><img src="${p.file_url}" style="max-width:160px;border-radius:8px;border:1px solid #223"/></div>`
      : `<div>${escapeText(p.text || '')}</div>`;
    const meta = el('div','pinline'); meta.textContent = `Закрепил ${p.pinned_by} • ${new Date(p.created_at).toLocaleString()}`;
    d.appendChild(meta);
    pinsBox.appendChild(d);
  });
}
showPinsBtn?.addEventListener('click', async () => {
  pinsBox.classList.toggle('hidden');
  if (!pinsBox.classList.contains('hidden')) await refreshPins();
});
socket.on('pins:update', refreshPins);

// attach files
attachBtn?.addEventListener('click', ()=> fileInput.click());
fileInput?.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const fd = new FormData(); fd.append('file', file);
  const resp = await fetch('/api/upload', { method:'POST', body: fd, credentials: 'include' });
  if (!resp.ok) { alert('Ошибка загрузки'); return; }
  const { url, name, mime } = await resp.json();
  const type = /^image\\//.test(mime) ? 'image' : 'file';
  const text = msgInput.value.trim();
  socket.emit('chat:send', { type, file_url: url, file_name: name, file_mime: mime, text });
  msgInput.value='';
  fileInput.value='';
});

// avatar
avatarInput?.addEventListener('change', async ()=>{
  const f = avatarInput.files?.[0]; if (!f) return;
  const fd = new FormData(); fd.append('avatar', f);
  const resp = await fetch('/api/me/avatar', { method:'POST', body: fd, credentials:'include' });
  if (!resp.ok) { alert('Ошибка загрузки аватара'); return; }
  // no special UI yet
});

// react sync
socket.on('react:sync', ({ message_id, reactions }) => {
  const li = messagesList.querySelector(`[data-id="${message_id}"]`);
  if (!li) return;
  const box = li.querySelector('.reactions');
  if (!box) return;
  box.innerHTML='';
  const counts = {};
  reactions.forEach(r => { counts[r.emoji] = (counts[r.emoji]||0) + 1; });
  Object.entries(counts).forEach(([emoji, count]) => {
    const pill = el('span', 'react-pill'); pill.textContent = `${emoji} ${count}`;
    pill.addEventListener('click', () => socket.emit('react:remove', { message_id, emoji }));
    box.appendChild(pill);
  });
});

// edited/deleted
socket.on('chat:edited', ({ id, text, edited_at }) => {
  const li = messagesList.querySelector(`[data-id="${id}"]`);
  if (!li) return;
  const body = li.querySelector('.message-body');
  body.innerHTML = linkify(text || '');
  const header = li.querySelector('.message-header');
  if (!header.querySelector('.edit-mark')) {
    const em = el('span','edit-mark'); em.textContent = '(изменено)'; header.appendChild(em);
  }
});
socket.on('chat:deleted', ({ id }) => {
  const li = messagesList.querySelector(`[data-id="${id}"]`);
  li?.remove();
});

// mark read when scrolling to bottom
messagesList.addEventListener('scroll', () => {
  const last = messagesList.lastElementChild;
  if (last && messagesList.scrollTop + messagesList.clientHeight >= messagesList.scrollHeight - 10) {
    socket.emit('room:read', { last_msg_id: Number(last.dataset.id) });
  }
});
