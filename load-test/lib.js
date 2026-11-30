// Utilitários compartilhados pelos testes (integração, carga, failover).
const WebSocket = require('ws');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS_URL = process.env.WS_URL || BASE_URL.replace(/^http/, 'ws') + '/ws';

async function http(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* resposta não-JSON */ }
  return { status: res.status, body: json, served: res.headers.get('x-served-by') };
}

// Cadastra (contrato do auth-service: username, email, password >= 8 com letra e número) e faz login.
async function registerAndLogin(prefix) {
  const username = `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 30);
  const password = 'senha12345';
  const reg = await http('POST', '/auth/register', { body: { username, email: `${username}@example.com`, password } });
  if (reg.status !== 201) throw new Error(`register ${username}: HTTP ${reg.status} ${JSON.stringify(reg.body)}`);
  const login = await http('POST', '/auth/login', { body: { login: username, password } });
  if (login.status !== 200) throw new Error(`login ${username}: HTTP ${login.status} ${JSON.stringify(login.body)}`);
  return { token: login.body.token, user: { id: login.body.user.id, username: login.body.user.username } };
}

// Abre o WebSocket e resolve quando o chat-service confirma a autenticação ({type:'connected', instance}).
function connectWS(token, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('timeout ao conectar WebSocket')); }, timeoutMs);
    ws.once('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('message', function first(raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'connected') {
        clearTimeout(timer);
        ws.off('message', first);
        ws.instance = msg.instance;
        resolve(ws);
      } else if (msg.type === 'error') {
        clearTimeout(timer);
        reject(new Error(`WS recusado: ${msg.code}`));
      }
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

module.exports = { BASE_URL, WS_URL, http, registerAndLogin, connectWS, sleep, percentile };
