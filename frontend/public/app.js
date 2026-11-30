/* Chat Distribuído — front-end (JS puro, sem build).
 * Segurança: nenhum dado vindo do servidor/usuário é inserido via innerHTML; tudo usa textContent. */
const API_BASE = window.API_BASE || '';

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key, value) {
  try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch { /* modo privado */ }
}
function readStoredUser() {
  try { return JSON.parse(readStorage('chat_user') || 'null'); } catch { return null; }
}

const state = {
  token: readStorage('chat_token'),
  user: readStoredUser(),
  conversations: [],
  contacts: [],
  contactStatuses: new Map(),
  contactsLoaded: false,
  usersById: new Map(),
  activeSidebarView: 'conversations',
  sidebarSearch: '',
  activeConvId: null,
  renderedMsgIds: new Set(),
  messageHistory: [],
  messageHistoryConvId: null,
  ws: null,
  reconnectTimer: null,
  reconnectAttempt: 0,
  hasConnectedBefore: false,
  selectToken: 0,
  presenceRequestToken: 0,
  contactSelectionMode: false,
  contactSelectionPurpose: null,
  selectedContactIds: new Set(),
  pendingAvatarDataUrl: null,
  removeAvatarOnSave: false,
};

const $ = (id) => document.getElementById(id);

// ---------- helpers de DOM (sempre textContent) ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'text') node.textContent = v;
    else node[k] = v;
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

let toastTimer = null;
function notify(message, { modal = false } = {}) {
  const open = modal && document.querySelector('dialog[open] .modal-error');
  if (open) { open.textContent = message; return; }
  const t = $('toast');
  t.textContent = message;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}
function clearModalErrors() {
  document.querySelectorAll('.modal-error').forEach((n) => { n.textContent = ''; });
}

// ---------- HTTP ----------
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  } catch {
    throw new Error('Não foi possível conectar ao servidor.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Token expirado/inválido em rota autenticada: encerra a sessão em vez de deixar a UI "quebrada".
    if (res.status === 401 && state.token && !path.startsWith('/auth/login') && !path.startsWith('/auth/register')) {
      endSession('Sessão expirada. Entre novamente.');
    }
    throw new Error(data.error?.message || `Erro HTTP ${res.status}`);
  }
  return data;
}

// ---------- tema ----------
function applyTheme(theme, persist = true) {
  const dark = theme === 'dark';
  document.body.classList.toggle('theme-dark', dark);
  $('btn-theme').textContent = dark ? '☀' : '☾';
  $('btn-theme').title = dark ? 'Usar tema claro' : 'Usar tema escuro';
  $('btn-theme').setAttribute('aria-label', dark ? 'Usar tema claro' : 'Usar tema escuro');
  $('btn-theme').setAttribute('aria-pressed', String(dark));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#17212b' : '#ffffff';
  if (persist) writeStorage('chat_theme', dark ? 'dark' : 'light');
}

applyTheme(readStorage('chat_theme') === 'dark' ? 'dark' : 'light', false);
$('btn-theme').onclick = () => applyTheme(document.body.classList.contains('theme-dark') ? 'light' : 'dark');

// ---------- autenticação ----------
function showTab(which) {
  const login = which === 'login';
  $('tab-login').classList.toggle('active', login);
  $('tab-register').classList.toggle('active', !login);
  $('login-form').classList.toggle('hidden', !login);
  $('register-form').classList.toggle('hidden', login);
  $('auth-error').textContent = '';
}
$('tab-login').onclick = () => showTab('login');
$('tab-register').onclick = () => showTab('register');

$('login-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  try {
    const data = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login: $('login-input').value.trim(), password: $('login-password').value }),
    });
    startSession(data.token, data.user);
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
};

$('register-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  const password = $('reg-password').value;
  if (password !== $('reg-password-confirm').value) {
    $('auth-error').textContent = 'As senhas não coincidem.';
    return;
  }
  const username = $('reg-username').value.trim();
  try {
    await api('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, email: $('reg-email').value.trim(), password }),
    });
    const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ login: username, password }) });
    startSession(data.token, data.user);
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
};

function resetChatUi() {
  state.conversations = [];
  state.contacts = [];
  state.contactStatuses = new Map();
  state.contactsLoaded = false;
  state.usersById = new Map();
  state.activeSidebarView = 'conversations';
  state.sidebarSearch = '';
  state.activeConvId = null;
  state.renderedMsgIds = new Set();
  state.messageHistory = [];
  state.messageHistoryConvId = null;
  state.contactSelectionMode = false;
  state.contactSelectionPurpose = null;
  state.selectedContactIds = new Set();
  state.pendingAvatarDataUrl = null;
  state.removeAvatarOnSave = false;
  $('conversation-list').replaceChildren();
  $('contacts-list').replaceChildren();
  renderContactSelectionBar();
  $('messages-box').replaceChildren(
    el('div', { class: 'chat-empty-state', id: 'chat-empty' },
      el('div', { class: 'chat-empty-icon', text: '✦' }),
      el('h3', { text: 'Seu espaço de mensagens' }),
      el('p', {},
        el('span', { text: 'Escolha uma conversa ou encontre alguém em ' }),
        el('strong', { text: 'Contatos' }),
        el('span', { text: '.' })
      )
    )
  );
  $('active-conv-title').textContent = 'Selecione uma conversa';
  $('active-conv-members').textContent = '';
  $('active-conv-status').className = 'status-line hidden';
  $('active-conv-status').replaceChildren();
  renderAvatarNode($('active-conv-avatar'), null, '•');
  $('active-conv-avatar').classList.remove('avatar-group');
  $('btn-manage-group').classList.add('hidden');
  $('btn-clear-conversation').classList.add('hidden');
  $('btn-hide-conversation').classList.add('hidden');
  $('message-input').disabled = true;
  $('btn-send').disabled = true;
  $('sidebar-search').value = '';
  switchSidebarView('conversations', { silent: true });
}

function stopSocket() {
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  const ws = state.ws;
  state.ws = null; // handlers antigos ignoram eventos de sockets que não são mais o atual
  if (ws) { try { ws.close(); } catch { /* já fechado */ } }
}

function endSession(message = '') {
  writeStorage('chat_token', null);
  writeStorage('chat_user', null);
  state.token = null;
  state.user = null;
  state.hasConnectedBefore = false;
  stopSocket();
  resetChatUi();
  $('chat-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
  $('auth-error').textContent = message;
}

$('btn-logout').onclick = () => endSession('');

function startSession(token, user) {
  state.token = token;
  state.user = user;
  writeStorage('chat_token', token);
  writeStorage('chat_user', JSON.stringify(user));

  $('auth-view').classList.add('hidden');
  $('chat-view').classList.remove('hidden');
  updateCurrentUserUi();
  switchSidebarView('conversations', { silent: true });

  connectWebSocket();
  // Carrega em paralelo. Ambas as rotas sincronizam a UI ao terminar para que
  // o avatar nunca dependa de /users responder antes de /conversations.
  loadConversations().catch((err) => notify(err.message));
  fetchAllUsers().catch(() => { /* a lista pública não pode impedir o login */ });
}

// ---------- WebSocket (reconexão com backoff exponencial) ----------
function setStatus(text, online) {
  $('ws-status').replaceChildren(el('span', { class: 'status-dot' }), el('span', { text }));
  $('ws-status').className = `status-line ${online ? 'online' : 'offline'}`;
}

function scheduleReconnect() {
  if (!state.token || state.reconnectTimer) return;
  const delay = Math.min(1000 * 2 ** state.reconnectAttempt, 15000) + Math.random() * 300;
  state.reconnectAttempt += 1;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    if (state.token) connectWebSocket();
  }, delay);
}

function connectWebSocket() {
  if (!state.token) return;
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = API_BASE ? new URL(API_BASE).host : location.host;
  const ws = new WebSocket(`${proto}//${host}/ws?token=${encodeURIComponent(state.token)}`);
  state.ws = ws;
  const isCurrent = () => state.ws === ws;

  ws.onopen = () => {
    if (!isCurrent()) return;
    state.reconnectAttempt = 0;
    setStatus('Online', true);
    // Após uma queda, mensagens publicadas enquanto estávamos fora não chegam por push: ressincroniza.
    if (state.hasConnectedBefore) resync();
    state.hasConnectedBefore = true;
  };

  ws.onclose = (ev) => {
    if (!isCurrent()) return;
    if (ev && ev.code === 4001) return endSession('Sessão inválida ou expirada. Entre novamente.');
    setStatus('Reconectando...', false);
    state.ws = null;
    scheduleReconnect();
  };

  ws.onerror = () => { /* o onclose cuida da reconexão */ };

  ws.onmessage = (event) => {
    if (!isCurrent()) return;
    let evt;
    try { evt = JSON.parse(event.data); } catch { return; }
    handleEvent(evt);
  };
}

async function resync() {
  try {
    await loadConversations();
    if (state.activeConvId) await loadHistory(state.activeConvId);
  } catch (err) {
    notify(err.message);
  }
}

function handleEvent(evt) {
  switch (evt.type) {
    case 'message_received': {
      const { conversation, message } = evt;
      if (!conversation || !message) return;
      upsertConversation(conversation, {
        content: message.content, senderUsername: message.senderUsername, createdAt: message.createdAt,
      });
      if (state.activeConvId === message.conversationId) appendMessage(message);
      break;
    }
    case 'message_sent': {
      // Confirmação do envio por WebSocket: mostra a própria mensagem mesmo se o push (Pub/Sub) atrasar.
      const items = evt.deliveries ? evt.deliveries : [evt];
      for (const d of items) {
        if (!d.conversation || !d.message) continue;
        upsertConversation(d.conversation, {
          content: d.message.content, senderUsername: d.message.senderUsername, createdAt: d.message.createdAt,
        });
        if (state.activeConvId === d.message.conversationId) appendMessage(d.message);
      }
      break;
    }
    case 'group_created':
    case 'user_joined':
      if (evt.group) upsertConversation(evt.group);
      break;
    case 'user_left':
      if (evt.userId === state.user.id) removeConversation(evt.groupId, true);
      else if (evt.group) upsertConversation(evt.group);
      break;
    case 'profile_updated':
      if (evt.user?.id) {
        if (evt.user.id === state.user.id) {
          state.user = { ...state.user, ...evt.user };
          writeStorage('chat_user', JSON.stringify(state.user));
          updateCurrentUserUi();
        }
        updateUserProfileEverywhere(evt.user);
        renderConversations();
        renderContacts();
      }
      break;
    case 'error':
      notify(evt.message || 'Erro ao processar a solicitação.');
      break;
    default:
      break;
  }
}

// ---------- conversas / contatos ----------
function formatLastSeen(iso) {
  if (!iso) return 'offline';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'offline';
  return `visto por último ${d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
}

function avatarLetter(value = '') {
  const text = String(value).trim();
  return text ? text[0].toUpperCase() : '•';
}

function avatarNode(user, className = 'avatar', fallback = '•', previewable = false) {
  const node = el('div', { class: className });
  renderAvatarNode(node, user, fallback, { previewable });
  return node;
}

function bindAvatarPreview(node, user, previewable = false) {
  node.classList.remove('avatar-clickable');
  node.removeAttribute('role');
  node.removeAttribute('tabindex');
  node.removeAttribute('title');
  node.dataset.userId = user?.id || '';
  node.dataset.avatarPreviewable = String(previewable);
  node.onclick = null;
  node.onkeydown = null;
  if (!previewable || !user?.avatarUrl) return;
  node.classList.add('avatar-clickable');
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  node.title = `Ampliar foto de ${user.username || 'usuário'}`;
  const open = (event) => {
    event?.stopPropagation();
    openAvatarPreview(user);
  };
  node.onclick = open;
  node.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open(event);
    }
  };
}

function renderAvatarNode(node, user, fallback = '•', { previewable = false } = {}) {
  node.replaceChildren();
  node.classList.remove('has-image');
  bindAvatarPreview(node, user, previewable);
  if (user?.avatarUrl) {
    const img = el('img', { class: 'avatar-image', alt: `Foto de ${user.username || 'usuário'}` });
    img.src = `${API_BASE}${user.avatarUrl}`;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => {
      node.classList.remove('has-image');
      node.replaceChildren(document.createTextNode(avatarLetter(user?.username || fallback)));
      bindAvatarPreview(node, user, false);
    };
    node.classList.add('has-image');
    node.append(img);
    return;
  }
  node.append(document.createTextNode(avatarLetter(user?.username || fallback)));
}

function openAvatarPreview(user) {
  if (!user?.avatarUrl) return;
  const modal = $('modal-avatar-viewer');
  const image = $('avatar-viewer-image');
  const name = $('avatar-viewer-name');
  name.textContent = user.username || 'Usuário';
  image.alt = `Foto de ${user.username || 'usuário'}`;
  image.src = `${API_BASE}${user.avatarUrl}`;
  modal.showModal();
}

function userProfileForId(userId) {
  if (!userId) return null;
  if (state.user?.id === userId) return state.user;
  return state.usersById.get(userId) || state.contacts.find((u) => u.id === userId) || null;
}

function syncConversationAvatarsFromDirectory() {
  if (state.usersById.size === 0) return;
  state.conversations = state.conversations.map((conv) => ({
    ...conv,
    members: conv.members?.map((member) => {
      const fresh = userProfileForId(member.id);
      return fresh
        ? { ...member, username: fresh.username || member.username, avatarUrl: fresh.avatarUrl || null, avatarUpdatedAt: fresh.avatarUpdatedAt || null }
        : member;
    }) || [],
  }));
}

// /users e /conversations são requisitados em paralelo no login. Esta função
// sincroniza a interface quando qualquer um deles termina, evitando depender
// da ordem de resposta. Também atualiza mensagens que foram abertas antes de
// o diretório de perfis terminar de carregar.
function refreshConversationProfileViews() {
  syncConversationAvatarsFromDirectory();
  renderConversations();
  if (state.activeConvId) {
    const active = state.conversations.find((c) => c.id === state.activeConvId);
    if (active) updateHeader(active);
    if (state.messageHistoryConvId === state.activeConvId) renderMessageHistory(state.messageHistory);
  }
}

function updateUserProfileEverywhere(user) {
  if (!user?.id) return;
  state.usersById.set(user.id, user);
  const contactIndex = state.contacts.findIndex((u) => u.id === user.id);
  if (contactIndex >= 0) state.contacts[contactIndex] = { ...state.contacts[contactIndex], ...user };
  state.conversations = state.conversations.map((conv) => ({
    ...conv,
    members: conv.members?.map((member) => member.id === user.id
      ? { ...member, username: user.username || member.username, avatarUrl: user.avatarUrl, avatarUpdatedAt: user.avatarUpdatedAt }
      : member) || [],
  }));

  document.querySelectorAll('.avatar[data-user-id]').forEach((node) => {
    if (node.dataset.userId !== user.id) return;
    const previewable = node.dataset.avatarPreviewable === 'true';
    renderAvatarNode(node, user, user.username, { previewable });
  });
  // Se o usuário ganhou/removeu foto enquanto a conversa já estava aberta,
  // mensagens antigas podem não ter (ou não dever mais ter) o nó do avatar.
  if (state.activeConvId && state.messageHistoryConvId === state.activeConvId) {
    renderMessageHistory(state.messageHistory);
  }
}

function updateCurrentUserUi() {
  if (!state.user) return;
  $('current-user-name').textContent = state.user.username;
  renderAvatarNode($('current-user-avatar'), state.user, state.user.username);
  $('profile-preview-name').textContent = state.user.username;
}

function conversationOtherMember(conv) {
  if (conv?.type !== 'direct') return null;
  const member = conv.members?.find((m) => m.id !== state.user.id);
  if (!member) return null;
  const profile = userProfileForId(member.id);
  // O chat-service mantém snapshots de identidade; o avatar vem do auth-service.
  return profile ? { ...member, ...profile, username: profile.username || member.username } : member;
}

function conversationTitle(conv) {
  if (conv.type === 'group') return conv.name ? `# ${conv.name}` : 'Grupo';
  const other = conversationOtherMember(conv);
  return other ? other.username : 'Conversa privada';
}

function formatConversationTime(value) {
  if (!value) return '';
  const date = new Date(value);
  const now = new Date();
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function contactStatusText(status) {
  if (!status) return 'verificando status...';
  return status.online ? 'online' : formatLastSeen(status.lastSeen);
}

async function loadPresenceStatus(conv) {
  const token = ++state.presenceRequestToken;
  const node = $('active-conv-status');
  if (!conv || conv.type !== 'direct') {
    node.className = 'status-line hidden';
    node.replaceChildren();
    return;
  }
  const other = conversationOtherMember(conv);
  if (!other) return;
  node.className = 'status-line offline';
  node.replaceChildren(el('span', { class: 'status-dot' }), el('span', { text: 'consultando status...' }));
  try {
    const data = await api(`/presence/users/${other.id}/status`);
    if (token !== state.presenceRequestToken || state.activeConvId !== conv.id) return;
    state.contactStatuses.set(other.id, data.status);
    node.className = `status-line ${data.status.online ? 'online' : 'offline'}`;
    node.replaceChildren(el('span', { class: 'status-dot' }), el('span', { text: data.status.online ? 'Online' : contactStatusText(data.status) }));
  } catch {
    if (token === state.presenceRequestToken) {
      node.className = 'status-line offline';
      node.replaceChildren(el('span', { class: 'status-dot' }), el('span', { text: 'status indisponível' }));
    }
  }
}

function renderConversations() {
  const query = state.sidebarSearch.trim().toLowerCase();
  const conversations = [...state.conversations]
    .sort((a, b) => new Date(b.lastMessage?.createdAt || b.createdAt || 0) - new Date(a.lastMessage?.createdAt || a.createdAt || 0))
    .filter((conv) => !query || conversationTitle(conv).toLowerCase().includes(query) || conv.lastMessage?.content?.toLowerCase().includes(query));

  const nodes = conversations.map((conv) => {
    const other = conversationOtherMember(conv);
    const preview = conv.lastMessage ? `${conv.lastMessage.senderUsername}: ${conv.lastMessage.content}` : 'Começar conversa';
    const row = el('div', { class: `conv-item${conv.id === state.activeConvId ? ' active' : ''}`, role: 'button', tabIndex: '0' },
      conv.type === 'group'
        ? el('div', { class: 'avatar conv-item-avatar avatar-group', text: '#' })
        : avatarNode(other, 'avatar conv-item-avatar', 'C', true),
      el('div', { class: 'conv-content' },
        el('div', { class: 'conv-top' },
          el('div', { class: 'conv-item-title' }, el('span', { text: conversationTitle(conv) })),
          el('span', { class: 'conv-time', text: formatConversationTime(conv.lastMessage?.createdAt || conv.createdAt) })
        ),
        el('div', { class: 'conv-item-sub', text: preview })
      )
    );
    const open = () => selectConversation(conv.id).catch((err) => notify(err.message));
    row.onclick = open;
    row.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } };
    return row;
  });
  $('conversation-list').replaceChildren(...nodes);
  $('conversation-empty').classList.toggle('hidden', conversations.length > 0);
}

function renderContactSelectionBar() {
  const bar = $('contacts-selection-bar');
  if (!bar) return;
  const count = state.selectedContactIds.size;
  const active = state.contactSelectionMode;
  bar.classList.toggle('hidden', !active);
  $('contacts-selection-count').textContent = `${count} ${count === 1 ? 'selecionado' : 'selecionados'}`;
  $('btn-broadcast').disabled = count === 0;
  $('btn-broadcast').textContent = state.contactSelectionPurpose === 'group' ? '👥' : '📣';
  $('btn-broadcast').title = state.contactSelectionPurpose === 'group' ? 'Criar grupo com os selecionados' : 'Enviar mensagem para os selecionados';
  $('btn-broadcast').setAttribute('aria-label', state.contactSelectionPurpose === 'group' ? 'Criar grupo com os selecionados' : 'Mensagem para vários contatos');
  $('btn-select-contacts').textContent = active ? 'Cancelar' : 'Selecionar';
  $('btn-select-contacts').classList.toggle('active', active);
  $('btn-select-contacts').setAttribute('aria-pressed', String(active));
}

function renderContacts() {
  const query = state.sidebarSearch.trim().toLowerCase();
  const contacts = state.contacts.filter((u) => u.username.toLowerCase().includes(query));
  const nodes = contacts.map((user) => {
    const status = state.contactStatuses.get(user.id);
    const online = Boolean(status?.online);
    const selected = state.selectedContactIds.has(user.id);
    const toggle = () => {
      if (state.contactSelectionMode) {
        if (state.selectedContactIds.has(user.id)) state.selectedContactIds.delete(user.id);
        else state.selectedContactIds.add(user.id);
        renderContacts();
      } else {
        openDirectContact(user).catch((err) => notify(err.message));
      }
    };
    const checkbox = state.contactSelectionMode
      ? el('input', { type: 'checkbox', class: 'contact-checkbox', checked: selected, ariaLabel: `Selecionar ${user.username}` })
      : null;
    if (checkbox) {
      checkbox.onclick = (event) => event.stopPropagation();
      checkbox.onchange = () => {
        if (checkbox.checked) state.selectedContactIds.add(user.id);
        else state.selectedContactIds.delete(user.id);
        renderContacts();
      };
    }
    const row = el('div', {
      class: `contact-row${selected ? ' selected' : ''}`,
      role: 'button',
      tabIndex: '0',
      dataset: { userId: user.id },
    },
      checkbox,
      avatarNode(user, 'avatar', user.username, true),
      el('div', { class: 'contact-content' },
        el('strong', { text: user.username }),
        el('span', { class: `status-line contact-status ${online ? 'online' : 'offline'}` },
          el('span', { class: 'status-dot' }),
          el('span', { text: contactStatusText(status) })
        )
      ),
      !state.contactSelectionMode ? el('span', { class: 'contact-action-icon', text: '›', title: 'Abrir conversa' }) : null,
      state.contactSelectionMode ? el('span', { class: 'contact-select-label', text: selected ? 'Selecionado' : 'Selecionar' }) : null
    );
    row.onclick = toggle;
    row.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
    };
    return row;
  });
  $('contacts-list').replaceChildren(...nodes);
  $('contacts-empty').classList.toggle('hidden', contacts.length > 0);
  $('contacts-count').textContent = String(state.contacts.length);
  $('contacts-count').classList.toggle('hidden', state.contacts.length === 0);
  $('contacts-subtitle').textContent = `${state.contacts.length} ${state.contacts.length === 1 ? 'pessoa' : 'pessoas'}`;
  renderContactSelectionBar();
}

async function fetchAllUsers(force = false) {
  if (!force && state.contactsLoaded) return state.contacts;
  const all = [];
  for (let offset = 0; offset < 5000; ) {
    const data = await api(`/users?limit=100&offset=${offset}`);
    all.push(...data.users);
    offset += data.users.length;
    if (data.users.length === 0 || offset >= data.pagination.total) break;
  }
  state.contacts = all.filter((u) => u.id !== state.user.id)
    .sort((a, b) => a.username.localeCompare(b.username, 'pt-BR'));
  state.usersById = new Map(all.map((u) => [u.id, u]));
  if (state.user?.id) state.usersById.set(state.user.id, state.user);
  state.contactsLoaded = true;
  refreshConversationProfileViews();
  if (state.activeSidebarView === 'contacts') renderContacts();
  return state.contacts;
}

async function refreshContactStatuses() {
  if (!state.contactsLoaded) return;
  const results = await Promise.all(state.contacts.map(async (user) => {
    try {
      const data = await api(`/presence/users/${user.id}/status`);
      return [user.id, data.status];
    } catch {
      return [user.id, { userId: user.id, online: false, lastSeen: null }];
    }
  }));
  state.contactStatuses = new Map(results);
  renderContacts();
  if (state.activeConvId) {
    const active = state.conversations.find((c) => c.id === state.activeConvId);
    if (active) updateHeader(active);
  }
}

async function loadContacts(force = false) {
  await fetchAllUsers(force);
  renderContacts();
  await refreshContactStatuses();
}

function setContactSelectionMode(active, purpose = null) {
  state.contactSelectionMode = Boolean(active);
  state.contactSelectionPurpose = active ? purpose : null;
  state.selectedContactIds.clear();
  if (state.activeSidebarView !== 'contacts') switchSidebarView('contacts', { silent: true });
  renderContacts();
}

function selectedContacts() {
  return state.contacts.filter((u) => state.selectedContactIds.has(u.id));
}

function openBroadcastComposer() {
  const selected = selectedContacts();
  if (selected.length === 0) return notify('Selecione pelo menos um contato.');
  clearModalErrors();
  $('broadcast-recipients').replaceChildren(...selected.map((user) =>
    el('span', { class: 'recipient-chip' },
      avatarNode(user, 'avatar avatar-mini', user.username),
      el('span', { text: user.username })
    )
  ));
  $('broadcast-message').value = '';
  $('modal-broadcast').showModal();
  setTimeout(() => $('broadcast-message').focus(), 0);
}

function openNewMessage() {
  switchSidebarView('contacts');
  state.contactSelectionMode = false;
  state.contactSelectionPurpose = null;
  state.selectedContactIds.clear();
  renderContacts();
  $('sidebar-search').focus();
  notify('Escolha um contato ou toque em "Selecionar" para enviar para vários.');
}

async function openDirectContact(user) {
  state.contactSelectionMode = false;
  state.contactSelectionPurpose = null;
  state.selectedContactIds.clear();
  switchSidebarView('conversations', { silent: true });
  const existing = state.conversations.find((c) => c.type === 'direct' && c.members.some((m) => m.id === user.id));
  if (existing) {
    await selectConversation(existing.id);
    return;
  }
  const result = await api('/conversations/direct', {
    method: 'POST',
    body: JSON.stringify({ recipient: user }),
  });
  upsertConversation(result.conversation);
  await selectConversation(result.conversation.id);
}

function switchSidebarView(view, { silent = false } = {}) {
  state.activeSidebarView = view;
  const isConversations = view === 'conversations';
  $('nav-conversations').classList.toggle('active', isConversations);
  $('nav-contacts').classList.toggle('active', !isConversations);
  $('nav-conversations').setAttribute('aria-selected', String(isConversations));
  $('nav-contacts').setAttribute('aria-selected', String(!isConversations));
  $('conversations-panel').classList.toggle('hidden', !isConversations);
  $('contacts-panel').classList.toggle('hidden', isConversations);
  if (isConversations) {
    state.contactSelectionMode = false;
    state.contactSelectionPurpose = null;
    state.selectedContactIds.clear();
    renderContactSelectionBar();
    renderConversations();
  } else if (!silent) {
    loadContacts().catch((err) => notify(err.message));
  } else {
    renderContacts();
  }
}

$('nav-conversations').onclick = () => switchSidebarView('conversations');
$('nav-contacts').onclick = () => switchSidebarView('contacts');
$('btn-refresh-contacts').onclick = () => loadContacts(true).catch((err) => notify(err.message));
$('sidebar-search').oninput = () => {
  state.sidebarSearch = $('sidebar-search').value;
  if (state.activeSidebarView === 'contacts') renderContacts();
  else renderConversations();
};

function upsertConversation(conv, lastMessage) {
  const idx = state.conversations.findIndex((c) => c.id === conv.id);
  const previous = idx >= 0 ? state.conversations[idx] : null;
  const merged = { ...conv, lastMessage: lastMessage || conv.lastMessage || previous?.lastMessage || null };
  if (idx >= 0) state.conversations[idx] = merged;
  else state.conversations.push(merged);
  renderConversations();
  if (state.activeConvId === conv.id) updateHeader(merged);
}

function removeConversation(convId, notifyUser = false) {
  const conv = state.conversations.find((c) => c.id === convId);
  state.conversations = state.conversations.filter((c) => c.id !== convId);
  if (state.activeConvId === convId) {
    state.activeConvId = null;
    state.renderedMsgIds = new Set();
    state.messageHistory = [];
    state.messageHistoryConvId = null;
    $('messages-box').replaceChildren(
      el('div', { class: 'chat-empty-state', id: 'chat-empty' },
        el('div', { class: 'chat-empty-icon', text: '✦' }),
        el('h3', { text: 'Seu espaço de mensagens' }),
        el('p', {}, el('span', { text: 'Escolha uma conversa ou encontre alguém em ' }), el('strong', { text: 'Contatos' }), el('span', { text: '.' }))
      )
    );
    $('active-conv-title').textContent = 'Selecione uma conversa';
    $('active-conv-members').textContent = '';
    $('active-conv-status').className = 'status-line hidden';
    $('active-conv-status').replaceChildren();
    renderAvatarNode($('active-conv-avatar'), null, '•');
    $('active-conv-avatar').classList.remove('avatar-group');
    $('btn-manage-group').classList.add('hidden');
    $('btn-clear-conversation').classList.add('hidden');
    $('btn-hide-conversation').classList.add('hidden');
    $('message-input').disabled = true;
    $('btn-send').disabled = true;
  }
  renderConversations();
  if (notifyUser && conv) notify(`Você saiu do grupo ${conv.name}.`);
}

async function loadConversations() {
  const data = await api('/conversations');
  state.conversations = data.conversations || [];
  // /conversations não contém avatarUrl: os membros são hidratados pelo diretório
  // do auth-service. A sincronização precisa ocorrer também aqui para cobrir a
  // condição de corrida em que esta resposta chega depois de /users.
  refreshConversationProfileViews();
}

function updateHeader(conv) {
  const other = conversationOtherMember(conv);
  $('active-conv-title').textContent = conversationTitle(conv);
  $('active-conv-members').textContent = conv.type === 'group' ? `${conv.members.length} participantes` : '';
  if (conv.type === 'group') {
    $('active-conv-avatar').classList.add('avatar-group');
    renderAvatarNode($('active-conv-avatar'), null, '#');
    $('active-conv-avatar').textContent = '#';
  } else {
    $('active-conv-avatar').classList.remove('avatar-group');
    renderAvatarNode($('active-conv-avatar'), other, other?.username || 'C', { previewable: true });
  }
  $('btn-manage-group').classList.toggle('hidden', conv.type !== 'group');
  $('btn-clear-conversation').classList.remove('hidden');
  $('btn-hide-conversation').classList.remove('hidden');
}

function renderMessageHistory(messages = state.messageHistory) {
  const box = $('messages-box');
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  state.messageHistory = Array.isArray(messages) ? [...messages] : [];
  box.replaceChildren();
  state.renderedMsgIds = new Set();
  for (const msg of state.messageHistory) appendMessage(msg, { scroll: false });
  if (wasNearBottom) box.scrollTop = box.scrollHeight;
}

async function loadHistory(convId) {
  const hist = await api(`/conversations/${convId}/messages?limit=100`);
  if (state.activeConvId !== convId) return; // o usuário já trocou de conversa
  state.messageHistoryConvId = convId;
  renderMessageHistory(hist.messages || []);
}

async function selectConversation(convId) {
  switchSidebarView('conversations', { silent: true });
  state.activeConvId = convId;
  state.messageHistory = [];
  state.messageHistoryConvId = convId;
  state.renderedMsgIds = new Set();
  $('messages-box').replaceChildren();
  const conv = state.conversations.find((c) => c.id === convId);
  if (conv) updateHeader(conv);
  $('message-input').disabled = false;
  $('btn-send').disabled = false;
  $('chat-empty')?.classList.add('hidden');
  renderConversations();
  await loadHistory(convId);
  await loadPresenceStatus(conv);
}

function appendMessage(msg, { scroll = true } = {}) {
  if (state.renderedMsgIds.has(msg.id)) return;
  if (state.messageHistoryConvId !== msg.conversationId) {
    state.messageHistoryConvId = msg.conversationId;
    state.messageHistory = [];
  }
  if (!state.messageHistory.some((item) => item.id === msg.id)) state.messageHistory.push(msg);
  const active = state.conversations.find((c) => c.id === msg.conversationId);
  if (active?.clearedAt && new Date(msg.createdAt) <= new Date(active.clearedAt)) return;
  state.renderedMsgIds.add(msg.id);

  const isMine = msg.senderId === state.user.id;
  const time = new Date(msg.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const sender = userProfileForId(msg.senderId) || { id: msg.senderId, username: msg.senderUsername };
  const content = el('div', { class: 'msg-content' },
    el('div', { class: 'msg-meta', text: `${isMine ? 'Você' : msg.senderUsername} • ${time}` }),
    el('div', { class: 'msg-text', text: msg.content })
  );
  const node = el(
    'div',
    { class: `msg${isMine ? ' mine' : ''}`, dataset: { msgId: msg.id } },
    !isMine && sender?.avatarUrl ? avatarNode(sender, 'avatar avatar-message', sender.username, true) : null,
    content
  );
  const box = $('messages-box');
  box.appendChild(node);
  if (scroll) box.scrollTop = box.scrollHeight;
}

// ---------- envio ----------
let clientSeq = 0;
$('message-form').onsubmit = async (e) => {
  e.preventDefault();
  const content = $('message-input').value.trim();
  if (!content || !state.activeConvId) return;

  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    $('message-input').value = '';
    state.ws.send(JSON.stringify({
      type: 'message', conversationId: state.activeConvId, content, clientMsgId: `c${Date.now()}-${++clientSeq}`,
    }));
    return;
  }
  try { // sem WebSocket: cai para REST, e só limpa o campo se o envio funcionar
    const res = await api('/messages', { method: 'POST', body: JSON.stringify({ conversationId: state.activeConvId, content }) });
    $('message-input').value = '';
    handleEvent({ type: 'message_sent', ...res });
  } catch (err) {
    notify(err.message);
  }
};

// ---------- estado pessoal da conversa ----------
async function clearConversationForMe() {
  const conv = state.conversations.find((c) => c.id === state.activeConvId);
  if (!conv) return;
  clearModalErrors();
  try {
    const res = await api(`/conversations/${conv.id}/clear`, { method: 'POST', body: JSON.stringify({}) });
    conv.clearedAt = res.state.clearedAt;
    conv.lastMessage = null;
    renderConversations();
    await loadHistory(conv.id);
    notify('Conversa limpa para você.');
  } catch (err) {
    notify(err.message, { modal: true });
  }
}

async function hideConversationForMe() {
  const conv = state.conversations.find((c) => c.id === state.activeConvId);
  if (!conv) return;
  clearModalErrors();
  try {
    await api(`/conversations/${conv.id}/me`, { method: 'DELETE' });
    removeConversation(conv.id);
    notify('Conversa apagada somente para você.');
  } catch (err) {
    notify(err.message, { modal: true });
  }
}

$('btn-clear-conversation').onclick = () => clearConversationForMe();
$('btn-hide-conversation').onclick = () => hideConversationForMe();

// ---------- perfil e CRUD do usuário ----------
function openProfileModal() {
  clearModalErrors();
  state.pendingAvatarDataUrl = null;
  state.removeAvatarOnSave = false;
  $('profile-username').value = state.user.username || '';
  $('profile-email').value = state.user.email || '';
  $('profile-current-password').value = '';
  $('profile-new-password').value = '';
  $('profile-new-password-confirm').value = '';
  $('btn-remove-profile-photo').disabled = !state.user.avatarUrl;
  renderAvatarNode($('profile-avatar-preview'), state.user, state.user.username);
  $('modal-profile').showModal();
}

async function fileToAvatarDataUrl(file) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Escolha uma imagem JPEG, PNG ou WebP.');
  if (file.size > 5 * 1024 * 1024) throw new Error('A imagem original deve ter até 5 MB.');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Não foi possível abrir a imagem.'));
      img.src = objectUrl;
    });
    const max = 512;
    const scale = Math.min(1, max / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
    const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
    const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, width, height);
    for (const quality of [0.86, 0.78, 0.68, 0.58]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= 700000) return dataUrl;
    }
    throw new Error('Não foi possível reduzir a foto para o limite de 512 KB.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

$('btn-profile').onclick = () => openProfileModal();
$('btn-profile-photo').onclick = () => $('profile-photo-input').click();
$('profile-photo-input').onchange = async () => {
  clearModalErrors();
  try {
    state.pendingAvatarDataUrl = await fileToAvatarDataUrl($('profile-photo-input').files[0]);
    state.removeAvatarOnSave = false;
    renderAvatarNode($('profile-avatar-preview'), null, state.user.username);
    $('profile-avatar-preview').classList.add('has-image');
    const img = el('img', { class: 'avatar-image', alt: 'Nova foto de perfil' });
    img.src = state.pendingAvatarDataUrl;
    $('profile-avatar-preview').replaceChildren(img);
    $('btn-remove-profile-photo').disabled = false;
  } catch (err) {
    $('profile-photo-input').value = '';
    notify(err.message, { modal: true });
  }
};

$('btn-remove-profile-photo').onclick = () => {
  state.pendingAvatarDataUrl = null;
  state.removeAvatarOnSave = Boolean(state.user.avatarUrl);
  $('profile-photo-input').value = '';
  $('btn-remove-profile-photo').disabled = true;
  renderAvatarNode($('profile-avatar-preview'), null, state.user.username);
};

$('form-profile').onsubmit = async (e) => {
  e.preventDefault();
  clearModalErrors();
  const username = $('profile-username').value.trim();
  const email = $('profile-email').value.trim();
  const newPassword = $('profile-new-password').value;
  const confirm = $('profile-new-password-confirm').value;
  const currentPassword = $('profile-current-password').value;
  const profileChanged = username !== state.user.username || email.toLowerCase() !== String(state.user.email || '').toLowerCase() || Boolean(newPassword);
  const passwordNeeded = Boolean(newPassword);
  if (newPassword !== confirm) return notify('As novas senhas não coincidem.', { modal: true });
  if (profileChanged && !currentPassword) return notify('Informe sua senha atual para salvar as alterações.', { modal: true });

  try {
    let updatedUser = state.user;
    let newToken = state.token;
    if (profileChanged) {
      const result = await api('/users/me', {
        method: 'PATCH',
        body: JSON.stringify({ username, email, currentPassword, ...(newPassword ? { newPassword } : {}) }),
      });
      updatedUser = result.user;
      newToken = result.token;
    }

    if (state.pendingAvatarDataUrl) {
      const result = await api('/users/me/avatar', { method: 'PUT', body: JSON.stringify({ dataUrl: state.pendingAvatarDataUrl }) });
      updatedUser = result.user;
    } else if (state.removeAvatarOnSave) {
      const result = await api('/users/me/avatar', { method: 'DELETE' });
      updatedUser = result.user;
    }

    const usernameChanged = state.user.username !== updatedUser.username;
    state.user = updatedUser;
    state.token = newToken;
    writeStorage('chat_user', JSON.stringify(state.user));
    writeStorage('chat_token', state.token);
    updateCurrentUserUi();
    $('modal-profile').close();
    state.contactsLoaded = false;
    await loadContacts(true).catch(() => {});
    await loadConversations().catch(() => {});
    if (usernameChanged || newPassword) {
      stopSocket();
      connectWebSocket();
    }
    notify('Perfil atualizado com sucesso.');
  } catch (err) {
    notify(err.message, { modal: true });
  }
};

$('btn-delete-account').onclick = () => {
  $('delete-account-password').value = '';
  $('delete-account-confirm').value = '';
  clearModalErrors();
  $('modal-profile').close();
  $('modal-delete-account').showModal();
  setTimeout(() => $('delete-account-password').focus(), 0);
};

$('form-delete-account').onsubmit = async (e) => {
  e.preventDefault();
  clearModalErrors();
  if ($('delete-account-confirm').value.trim().toUpperCase() !== 'EXCLUIR') {
    return notify('Digite EXCLUIR para confirmar.', { modal: true });
  }
  try {
    await api('/users/me', {
      method: 'DELETE',
      body: JSON.stringify({ currentPassword: $('delete-account-password').value }),
    });
    $('modal-delete-account').close();
    endSession('Conta excluída.');
  } catch (err) {
    notify(err.message, { modal: true });
  }
};

// ---------- modais ----------
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.onclick = () => $(btn.dataset.close).close();
});
$('btn-close-avatar-viewer').onclick = () => $('modal-avatar-viewer').close();
$('modal-avatar-viewer').onclick = (event) => { if (event.target === $('modal-avatar-viewer')) $('modal-avatar-viewer').close(); };

// Compatibilidade com os modais existentes: reutiliza o cache da aba Contatos.
async function fetchOtherUsers() {
  return fetchAllUsers();
}

function renderUserCheckboxes(containerId, users) {
  const rows = users.map((u) => el(
    'label',
    { class: 'user-check-row', dataset: { name: u.username.toLowerCase() } },
    el('span', { text: u.username }),
    el('input', { type: 'checkbox', value: u.id, dataset: { username: u.username } })
  ));
  $(containerId).replaceChildren(...rows);
}

const pickedUsers = (listId) => [...$(listId).querySelectorAll('input:checked')]
  .map((i) => ({ id: i.value, username: i.dataset.username }));

function beginGroupSelection() {
  switchSidebarView('contacts');
  state.contactSelectionMode = true;
  state.contactSelectionPurpose = 'group';
  state.selectedContactIds.clear();
  renderContacts();
  notify('Selecione os participantes e toque em 👥 para criar o grupo.');
}

$('btn-new-direct').onclick = () => openNewMessage();
$('btn-select-contacts').onclick = () => setContactSelectionMode(!state.contactSelectionMode, state.contactSelectionPurpose || 'broadcast');
$('btn-broadcast').onclick = () => {
  if (state.contactSelectionPurpose === 'group') openGroupNameComposer();
  else openBroadcastComposer();
};

function openGroupNameComposer() {
  const selected = selectedContacts();
  if (selected.length === 0) return notify('Selecione pelo menos um participante.');
  clearModalErrors();
  $('group-name-input').value = '';
  $('group-selected-members').replaceChildren(...selected.map((user) =>
    el('span', { class: 'recipient-chip' },
      avatarNode(user, 'avatar avatar-mini', user.username),
      el('span', { text: user.username })
    )
  ));
  $('modal-group').showModal();
  setTimeout(() => $('group-name-input').focus(), 0);
}

$('form-broadcast').onsubmit = async (e) => {
  e.preventDefault();
  clearModalErrors();
  const recipients = selectedContacts();
  const content = $('broadcast-message').value.trim();
  if (recipients.length === 0) return notify('Selecione pelo menos um contato.', { modal: true });
  if (!content) return notify('Digite uma mensagem.', { modal: true });
  try {
    const res = await api('/messages', {
      method: 'POST',
      body: JSON.stringify({
        recipients: recipients.map((user) => ({ id: user.id, username: user.username })),
        content,
      }),
    });
    $('modal-broadcast').close();
    state.selectedContactIds.clear();
    state.contactSelectionMode = false;
    state.contactSelectionPurpose = null;
    renderContacts();
    handleEvent({ type: 'message_sent', ...res });
    await loadConversations();
    notify(`Mensagem enviada para ${recipients.length} ${recipients.length === 1 ? 'contato' : 'contatos'}.`);
  } catch (err) {
    notify(err.message, { modal: true });
  }
};

$('btn-new-group').onclick = () => beginGroupSelection();

$('form-group').onsubmit = async (e) => {
  e.preventDefault();
  clearModalErrors();
  const members = selectedContacts();
  const name = $('group-name-input').value.trim();
  if (members.length === 0) return notify('Selecione pelo menos um participante.', { modal: true });
  if (!name) return notify('Informe um nome para o grupo.', { modal: true });
  try {
    const res = await api('/groups', {
      method: 'POST',
      body: JSON.stringify({ name, members: members.map((user) => ({ id: user.id, username: user.username })) }),
    });
    $('group-name-input').value = '';
    $('group-selected-members').replaceChildren();
    $('modal-group').close();
    state.selectedContactIds.clear();
    state.contactSelectionMode = false;
    state.contactSelectionPurpose = null;
    renderContacts();
    upsertConversation(res.group);
    await selectConversation(res.group.id);
  } catch (err) {
    notify(err.message, { modal: true });
  }
};

async function leaveOrRemove(conv, userId) {
  const res = await api(`/groups/${conv.id}/members/${userId}`, { method: 'DELETE' });
  $('modal-manage-group').close();
  if (userId === state.user.id) removeConversation(conv.id, true);
  else upsertConversation(res.group);
}

$('btn-manage-group').onclick = async () => {
  const conv = state.conversations.find((c) => c.id === state.activeConvId);
  if (!conv || conv.type !== 'group') return;
  clearModalErrors();
  const me = conv.members.find((m) => m.id === state.user.id);
  const iAmAdmin = me?.role === 'admin';

  const rows = conv.members.map((m) => {
    const isMe = m.id === state.user.id;
    let action = null;
    if (isMe) action = el('button', { type: 'button', class: 'btn-ghost', text: 'Sair do grupo' });
    else if (iAmAdmin) action = el('button', { type: 'button', class: 'btn-ghost', text: 'Remover' });
    if (action) {
      action.onclick = () => leaveOrRemove(conv, m.id).catch((err) => notify(err.message, { modal: true }));
    }
    const label = `${m.username}${isMe ? ' (você)' : ''}${m.role === 'admin' ? ' · admin' : ''}`;
    return el('div', { class: 'user-check-row' }, el('span', { text: label }), action);
  });
  $('current-group-members').replaceChildren(...rows);
  $('add-group-members-list').replaceChildren(el('small', { class: 'hint', text: 'Carregando usuários...' }));
  $('modal-manage-group').showModal();

  try {
    const users = await fetchOtherUsers();
    renderUserCheckboxes('add-group-members-list', users.filter((u) => !conv.members.some((m) => m.id === u.id)));
  } catch (err) {
    $('add-group-members-list').replaceChildren();
    notify(err.message, { modal: true });
  }
};

$('btn-confirm-add-members').onclick = async () => {
  clearModalErrors();
  const members = pickedUsers('add-group-members-list');
  if (members.length === 0) return notify('Selecione ao menos um usuário.', { modal: true });
  try {
    const res = await api(`/groups/${state.activeConvId}/members`, { method: 'POST', body: JSON.stringify({ members }) });
    $('modal-manage-group').close();
    upsertConversation(res.group);
  } catch (err) {
    notify(err.message, { modal: true });
  }
};

if (state.token && state.user) startSession(state.token, state.user);
