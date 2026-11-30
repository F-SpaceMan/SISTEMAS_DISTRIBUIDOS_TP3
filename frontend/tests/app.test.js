const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const JS = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

const ME = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const BOB = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };
const T = '2026-01-01T10:00:00.000Z';

const member = (u, role = 'member') => ({ id: u.id, username: u.username, role });
const direct = (id = 'c-direct', other = BOB) => ({ id, type: 'direct', name: null, createdAt: T, members: [member(ME), member(other)] });
const group = (id = 'g1', name = 'SD', myRole = 'admin') => ({
  id, type: 'group', name, createdAt: T, members: [member(ME, myRole), member(BOB, myRole === 'admin' ? 'member' : 'admin')],
});
const msg = (over = {}) => ({ id: 'm1', conversationId: 'c-direct', senderId: BOB.id, senderUsername: 'bob', content: 'oi', createdAt: T, ...over });

class FakeWS {
  static instances = [];
  static OPEN = 1;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeWS.instances.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.closedByClient = true; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(obj) { this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) }); }
  serverClose(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
}

/** Sobe a página real + app.js real. `routes`: [[regex de "METHOD path", (url, opts) => ({status?, body})]] */
async function boot({ routes = [], stored = null } = {}) {
  FakeWS.instances = [];
  const dom = new JSDOM(HTML, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  if (stored) {
    window.localStorage.setItem('chat_token', stored.token);
    window.localStorage.setItem('chat_user', JSON.stringify(stored.user));
  }
  const calls = [];
  window.fetch = jest.fn(async (url, opts = {}) => {
    const key = `${opts.method || 'GET'} ${url}`;
    calls.push(key);
    for (const [re, handler] of routes) {
      if (re.test(key)) {
        const out = await handler(url, opts);
        if (out instanceof Error) throw out;
        const status = out.status ?? 200;
        return { ok: status >= 200 && status < 300, status, json: async () => out.body ?? {} };
      }
    }
    return { ok: false, status: 404, json: async () => ({ error: { message: 'rota não mockada' } }) };
  });
  window.WebSocket = FakeWS;
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  // timers controlados pelo teste (reconexão, toast)
  const timers = [];
  window.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  window.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].fn = null; };
  const runTimers = () => { const t = timers.splice(0); t.forEach((x) => x.fn && x.fn()); return t.map((x) => x.ms); };

  window.eval(JS);
  const $ = (id) => document.getElementById(id);
  const flush = () => new Promise((r) => setImmediate(r));
  const settle = async () => { for (let i = 0; i < 5; i++) await flush(); };
  const submit = (id) => $(id).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const click = (n) => n.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const ws = () => FakeWS.instances.at(-1);
  const convItems = () => [...document.querySelectorAll('#conversation-list .conv-item')];
  const msgs = () => [...document.querySelectorAll('#messages-box .msg')];
  return { window, document, $, flush, settle, submit, click, ws, calls, timers, runTimers, convItems, msgs };
}

const loggedIn = (conversations = [], extra = []) => ({
  stored: { token: 'tok', user: ME },
  routes: [[/^GET \/conversations$/, () => ({ body: { conversations } })], ...extra],
});

describe('segurança: nenhum dado do servidor vira HTML (XSS armazenado)', () => {
  const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

  test('nome de grupo, nome de usuário e prévia são exibidos como TEXTO na lista de conversas', async () => {
    const g = { ...group('g1', evil), lastMessage: { content: evil, senderUsername: evil, createdAt: T } };
    const app = await boot(loggedIn([g]));
    await app.settle();
    const list = app.document.getElementById('conversation-list');
    expect(list.querySelector('img, script')).toBeNull();
    expect(list.textContent).toContain(evil);
    expect(app.window.__pwned).toBeUndefined();
  });

  test('conteúdo e remetente das mensagens aparecem como texto', async () => {
    const app = await boot(loggedIn([direct()], [[/messages\?limit=100/, () => ({ body: { messages: [msg({ content: evil, senderUsername: evil })] } })]]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('messages-box').querySelector('img, script')).toBeNull();
    expect(app.$('messages-box').textContent).toContain(evil);
  });

  test('lista de usuários para novo grupo/1:1 escapa nomes maliciosos', async () => {
    const bad = { id: '33333333-3333-4333-8333-333333333333', username: '"><img src=x onerror=alert(1)>' };
    const app = await boot(loggedIn([], [[/^GET \/users/, () => ({ body: { users: [bad], pagination: { total: 1 } } })]]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    expect(app.$('contacts-list').querySelector('img')).toBeNull();
    expect(app.$('contacts-list').textContent).toContain(bad.username);
  });
});

describe('autenticação', () => {
  test('sem sessão: mostra a tela de login; sem chamadas à API', async () => {
    const app = await boot();
    expect(app.$('auth-view').classList.contains('hidden')).toBe(false);
    expect(app.$('chat-view').classList.contains('hidden')).toBe(true);
    expect(app.window.fetch).not.toHaveBeenCalled();
  });

  test('login válido: guarda token, abre o chat, conecta o WebSocket com o token', async () => {
    const app = await boot({ routes: [
      [/POST \/auth\/login/, () => ({ body: { token: 'jwt123', user: ME } })],
      [/GET \/conversations$/, () => ({ body: { conversations: [] } })],
    ] });
    app.$('login-input').value = 'alice';
    app.$('login-password').value = 'senha12345';
    app.submit('login-form');
    await app.settle();
    expect(app.$('chat-view').classList.contains('hidden')).toBe(false);
    expect(app.$('current-user-name').textContent).toBe('alice');
    expect(app.window.localStorage.getItem('chat_token')).toBe('jwt123');
    expect(app.ws().url).toBe('ws://localhost/ws?token=jwt123');
  });

  test('credenciais inválidas (401 no login) mostram erro e NÃO derrubam a tela', async () => {
    const app = await boot({ routes: [[/POST \/auth\/login/, () => ({ status: 401, body: { error: { message: 'Credenciais inválidas' } } })]] });
    app.$('login-input').value = 'x'; app.$('login-password').value = 'y';
    app.submit('login-form');
    await app.settle();
    expect(app.$('auth-error').textContent).toBe('Credenciais inválidas');
    expect(app.$('chat-view').classList.contains('hidden')).toBe(true);
  });

  test('falha de rede mostra mensagem amigável', async () => {
    const app = await boot({ routes: [[/POST \/auth\/login/, () => new TypeError('Failed to fetch')]] });
    app.$('login-input').value = 'x'; app.$('login-password').value = 'y';
    app.submit('login-form');
    await app.settle();
    expect(app.$('auth-error').textContent).toMatch(/conectar ao servidor/);
  });

  test('cadastro: senhas diferentes não chamam a API', async () => {
    const app = await boot();
    app.click(app.$('tab-register'));
    app.$('reg-username').value = 'novo'; app.$('reg-email').value = 'n@e.com';
    app.$('reg-password').value = 'senha12345'; app.$('reg-password-confirm').value = 'outra12345';
    app.submit('register-form');
    await app.settle();
    expect(app.$('auth-error').textContent).toMatch(/não coincidem/);
    expect(app.window.fetch).not.toHaveBeenCalled();
  });

  test('cadastro válido registra e já faz login', async () => {
    const app = await boot({ routes: [
      [/POST \/auth\/register/, () => ({ status: 201, body: { user: ME } })],
      [/POST \/auth\/login/, () => ({ body: { token: 't', user: ME } })],
      [/GET \/conversations$/, () => ({ body: { conversations: [] } })],
    ] });
    app.click(app.$('tab-register'));
    app.$('reg-username').value = 'alice'; app.$('reg-email').value = 'a@e.com';
    app.$('reg-password').value = 'senha12345'; app.$('reg-password-confirm').value = 'senha12345';
    app.submit('register-form');
    await app.settle();
    expect(app.calls.slice(0, 2)).toEqual(['POST /auth/register', 'POST /auth/login']);
    expect(app.$('chat-view').classList.contains('hidden')).toBe(false);
  });

  test('token expirado (401 numa rota autenticada) encerra a sessão com aviso', async () => {
    const app = await boot({ stored: { token: 'velho', user: ME }, routes: [[/GET \/conversations$/, () => ({ status: 401, body: { error: { message: 'Token expirado' } } })]] });
    await app.settle();
    expect(app.$('auth-view').classList.contains('hidden')).toBe(false);
    expect(app.$('auth-error').textContent).toMatch(/Sessão expirada/);
    expect(app.window.localStorage.getItem('chat_token')).toBeNull();
    expect(app.ws().closedByClient).toBe(true);
  });

  test('localStorage com usuário corrompido não quebra a página', async () => {
    const dom = new JSDOM(HTML, { url: 'http://localhost/', runScripts: 'outside-only' });
    dom.window.localStorage.setItem('chat_user', '{quebrado');
    expect(() => dom.window.eval(JS)).not.toThrow();
  });

  test('logout limpa a sessão, fecha o socket e não reconecta', async () => {
    const app = await boot(loggedIn());
    await app.settle();
    const first = app.ws();
    app.click(app.$('btn-logout'));
    expect(app.window.localStorage.getItem('chat_token')).toBeNull();
    expect(first.closedByClient).toBe(true);
    first.serverClose(1000); // evento tardio do socket antigo
    app.runTimers();
    expect(FakeWS.instances).toHaveLength(1);
  });
});

describe('fotos de perfil: contatos, conversas e ampliação', () => {
  test('a mesma foto do contato aparece na lista de conversas, no cabeçalho e nas mensagens recebidas', async () => {
    const bob = { ...BOB, avatarUrl: '/users/22222222-2222-4222-8222-222222222222/avatar?v=123', avatarUpdatedAt: T };
    const conv = direct('c-avatar', bob); // o chat-service só fornece id/nome; avatar vem do diretório de usuários
    const app = await boot(loggedIn([conv], [
      [/^GET \/users\?limit=100&offset=0$/, () => ({ body: { users: [ME, bob], pagination: { total: 2 } } })],
      [/messages\?limit=100/, () => ({ body: { messages: [msg({ conversationId: 'c-avatar' })] } })],
    ]));
    await app.settle();

    const sidebarImg = app.convItems()[0].querySelector('.conv-item-avatar img');
    expect(sidebarImg?.getAttribute('src')).toContain('/users/22222222-2222-4222-8222-222222222222/avatar?v=123');

    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('active-conv-avatar').querySelector('img')?.getAttribute('src')).toContain('avatar?v=123');
    expect(app.msgs()[0].querySelector('.avatar-message img')?.getAttribute('src')).toContain('avatar?v=123');
  });

  test('corrige a corrida: se /conversations chegar antes de /users, os avatares aparecem depois da hidratação', async () => {
    const bob = { ...BOB, avatarUrl: `/users/${BOB.id}/avatar?v=late`, avatarUpdatedAt: T };
    let resolveDirectory;
    const directoryPending = new Promise((resolve) => { resolveDirectory = resolve; });
    const app = await boot(loggedIn([direct('c-avatar-race')], [
      [/^GET \/users\?limit=100&offset=0$/, () => directoryPending],
      [/messages\?limit=100/, () => ({ body: { messages: [msg({ conversationId: 'c-avatar-race' })] } })],
    ]));

    await app.settle(); // conversas e histórico já chegaram; diretório ainda está pendente
    expect(app.convItems()[0].querySelector('.conv-item-avatar img')).toBeNull();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('active-conv-avatar').querySelector('img')).toBeNull();

    resolveDirectory({ body: { users: [ME, bob], pagination: { total: 2 } } });
    await app.settle();
    expect(app.convItems()[0].querySelector('.conv-item-avatar img')?.getAttribute('src')).toContain('avatar?v=late');
    expect(app.$('active-conv-avatar').querySelector('img')?.getAttribute('src')).toContain('avatar?v=late');
    expect(app.msgs()[0].querySelector('.avatar-message img')?.getAttribute('src')).toContain('avatar?v=late');
  });

  test('clicar na foto abre o visualizador ampliado sem abrir a conversa', async () => {
    const bob = { ...BOB, avatarUrl: '/users/22222222-2222-4222-8222-222222222222/avatar?v=456' };
    const app = await boot(loggedIn([direct('c-avatar-click', bob)], [
      [/^GET \/users\?limit=100&offset=0$/, () => ({ body: { users: [ME, bob], pagination: { total: 2 } } })],
    ]));
    await app.settle();

    const avatar = app.convItems()[0].querySelector('.conv-item-avatar');
    app.click(avatar);
    await app.settle();
    expect(app.$('modal-avatar-viewer').hasAttribute('open')).toBe(true);
    expect(app.$('avatar-viewer-name').textContent).toBe('bob');
    expect(app.$('avatar-viewer-image').getAttribute('src')).toContain('avatar?v=456');
    expect(app.$('active-conv-title').textContent).toBe('Selecione uma conversa');
  });

  test('uma atualização de foto enquanto a conversa está aberta atualiza lista, cabeçalho e mensagens já renderizadas', async () => {
    const app = await boot(loggedIn([direct()], [
      [/^GET \/users\?limit=100&offset=0$/, () => ({ body: { users: [ME, BOB], pagination: { total: 2 } } })],
      [/messages\?limit=100/, () => ({ body: { messages: [msg()] } })],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.msgs()[0].querySelector('.avatar-message img')).toBeNull();

    app.ws().receive({
      type: 'profile_updated',
      user: { id: BOB.id, username: 'bob', avatarUrl: `/users/${BOB.id}/avatar?v=789`, avatarUpdatedAt: T },
    });
    await app.settle();

    expect(app.convItems()[0].querySelector('.conv-item-avatar img')?.getAttribute('src')).toContain('avatar?v=789');
    expect(app.$('active-conv-avatar').querySelector('img')?.getAttribute('src')).toContain('avatar?v=789');
    expect(app.msgs()[0].querySelector('.avatar-message img')?.getAttribute('src')).toContain('avatar?v=789');
  });
});

describe('WebSocket: reconexão e ressincronização', () => {
  test('queda → "Reconectando...", novo socket com backoff crescente, e volta "Online"', async () => {
    const app = await boot(loggedIn());
    await app.settle();
    app.ws().open();
    expect(app.$('ws-status').textContent).toBe('Online');

    app.ws().serverClose(1006);
    expect(app.$('ws-status').textContent).toBe('Reconectando...');
    const [d1] = app.runTimers();
    expect(FakeWS.instances).toHaveLength(2);
    app.ws().serverClose(1006);
    const [d2] = app.runTimers();
    expect(d2).toBeGreaterThan(d1); // backoff exponencial
    expect(FakeWS.instances).toHaveLength(3);
    app.ws().open();
    expect(app.$('ws-status').textContent).toBe('Online');
  });

  test('fechamento 4001 (token inválido) encerra a sessão em vez de reconectar em loop', async () => {
    const app = await boot(loggedIn());
    await app.settle();
    app.ws().open();
    app.ws().serverClose(4001);
    expect(app.$('auth-view').classList.contains('hidden')).toBe(false);
    app.runTimers();
    expect(FakeWS.instances).toHaveLength(1);
  });

  test('ao reconectar, recarrega conversas e o histórico aberto (mensagens perdidas durante a queda)', async () => {
    const app = await boot(loggedIn([direct()], [[/messages\?limit=100/, () => ({ body: { messages: [] } })]]));
    await app.settle();
    app.ws().open();
    app.click(app.convItems()[0]);
    await app.settle();
    const before = app.calls.length;
    app.ws().serverClose(1006);
    app.runTimers();
    app.ws().open();
    await app.settle();
    const added = app.calls.slice(before);
    expect(added).toContain('GET /conversations');
    expect(added.some((c) => /messages\?limit=100/.test(c))).toBe(true);
  });

  test('eventos de um socket antigo são ignorados', async () => {
    const app = await boot(loggedIn([direct()]));
    await app.settle();
    const old = app.ws();
    old.open();
    old.serverClose(1006);
    app.runTimers();
    old.receive({ type: 'error', message: 'fantasma' });
    expect(app.$('toast').classList.contains('hidden')).toBe(true);
  });
});

describe('eventos em tempo real', () => {
  test('message_received atualiza lista e prévia SEM nova chamada HTTP e mostra na conversa aberta; não duplica', async () => {
    const app = await boot(loggedIn([direct()], [[/messages\?limit=100/, () => ({ body: { messages: [] } })]]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    const calls = app.calls.length;

    const ev = { type: 'message_received', conversation: direct(), message: msg({ id: 'novo', content: 'tempo real' }) };
    app.ws().receive(ev);
    app.ws().receive(ev); // duplicata (ex.: message_sent + push)
    expect(app.msgs()).toHaveLength(1);
    expect(app.msgs()[0].textContent).toContain('tempo real');
    expect(app.convItems()[0].textContent).toContain('bob: tempo real');
    expect(app.calls).toHaveLength(calls);
  });

  test('mensagem de OUTRA conversa só atualiza a prévia; a conversa mais recente sobe para o topo', async () => {
    const app = await boot(loggedIn([direct('c1'), group('g1', 'SD')]));
    await app.settle();
    app.ws().receive({ type: 'message_received', conversation: group('g1', 'SD'), message: msg({ id: 'x', conversationId: 'g1', content: 'no grupo', createdAt: '2026-02-01T00:00:00.000Z' }) });
    expect(app.msgs()).toHaveLength(0);
    expect(app.convItems()[0].textContent).toContain('# SD');
    expect(app.convItems()[0].textContent).toContain('no grupo');
  });

  test('message_received de conversa nova (1ª mensagem) cria o item na lista', async () => {
    const app = await boot(loggedIn([]));
    await app.settle();
    app.ws().receive({ type: 'message_received', conversation: direct('novo'), message: msg({ conversationId: 'novo', content: 'olá!' }) });
    expect(app.convItems()).toHaveLength(1);
    expect(app.convItems()[0].textContent).toContain('bob');
  });

  test('group_created e user_joined inserem/atualizam o grupo', async () => {
    const app = await boot(loggedIn([]));
    await app.settle();
    app.ws().receive({ type: 'group_created', group: group('g9', 'Novo') });
    expect(app.convItems()[0].textContent).toContain('# Novo');
    app.ws().receive({ type: 'user_joined', group: { ...group('g9', 'Novo'), name: 'Renomeado' } });
    expect(app.convItems()).toHaveLength(1);
    expect(app.convItems()[0].textContent).toContain('# Renomeado');
  });

  test('user_left comigo: remove o grupo, fecha a conversa aberta e desabilita o envio', async () => {
    const app = await boot(loggedIn([group('g1')], [[/messages\?limit=100/, () => ({ body: { messages: [msg({ conversationId: 'g1' })] } })]]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('message-input').disabled).toBe(false);
    app.ws().receive({ type: 'user_left', groupId: 'g1', userId: ME.id });
    expect(app.convItems()).toHaveLength(0);
    expect(app.$('message-input').disabled).toBe(true);
    expect(app.msgs()).toHaveLength(0);
    expect(app.$('toast').textContent).toMatch(/saiu do grupo/);
  });

  test('user_left de outra pessoa atualiza os membros no cabeçalho', async () => {
    const app = await boot(loggedIn([group('g1')], [[/messages\?limit=100/, () => ({ body: { messages: [] } })]]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('active-conv-members').textContent).toContain('bob');
    app.ws().receive({ type: 'user_left', groupId: 'g1', userId: BOB.id, group: { ...group('g1'), members: [member(ME, 'admin')] } });
    expect(app.$('active-conv-members').textContent).toBe('alice');
  });

  test('evento "error" do servidor vira aviso; JSON inválido é ignorado sem quebrar', async () => {
    const app = await boot(loggedIn());
    await app.settle();
    expect(() => app.ws().receive('{nao-json')).not.toThrow();
    app.ws().receive({ type: 'error', message: 'Mensagem muito longa' });
    expect(app.$('toast').textContent).toBe('Mensagem muito longa');
  });
});

describe('conversas e envio', () => {
  test('corrida: histórico atrasado de A não sobrescreve a conversa B aberta depois', async () => {
    let releaseA;
    const histA = new Promise((r) => { releaseA = r; });
    const app = await boot(loggedIn([direct('A'), direct('B', { id: '33333333-3333-4333-8333-333333333333', username: 'carol' })], [
      [/conversations\/A\/messages/, async () => { await histA; return { body: { messages: [msg({ id: 'a1', content: 'da conversa A' })] } }; }],
      [/conversations\/B\/messages/, () => ({ body: { messages: [msg({ id: 'b1', conversationId: 'B', content: 'da conversa B' })] } })],
    ]));
    await app.settle();
    const items = app.convItems();
    const itemA = items.find((i) => i.textContent.includes('bob'));
    const itemB = items.find((i) => i.textContent.includes('carol'));
    app.click(itemA);
    app.click(itemB);
    await app.settle();
    releaseA();
    await app.settle();
    expect(app.$('messages-box').textContent).toContain('da conversa B');
    expect(app.$('messages-box').textContent).not.toContain('da conversa A');
  });

  test('envio com WebSocket aberto: manda JSON com conversationId/clientMsgId e limpa o campo', async () => {
    const app = await boot(loggedIn([direct()], [[/messages\?limit=100/, () => ({ body: { messages: [] } })]]));
    await app.settle();
    app.ws().open();
    app.click(app.convItems()[0]);
    await app.settle();
    app.$('message-input').value = '  olá  ';
    app.submit('message-form');
    expect(app.ws().sent[0]).toMatchObject({ type: 'message', conversationId: 'c-direct', content: 'olá' });
    expect(app.ws().sent[0].clientMsgId).toBeTruthy();
    expect(app.$('message-input').value).toBe('');
  });

  test('mensagem vazia ou sem conversa aberta não envia nada', async () => {
    const app = await boot(loggedIn([direct()]));
    await app.settle();
    app.ws().open();
    app.$('message-input').value = 'sem conversa';
    app.submit('message-form');
    app.click(app.convItems()[0]);
    app.$('message-input').value = '   ';
    app.submit('message-form');
    expect(app.ws().sent).toHaveLength(0);
  });

  test('sem WebSocket: cai para REST; se falhar, o texto digitado é preservado e há aviso', async () => {
    let fail = true;
    const app = await boot(loggedIn([direct()], [
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
      [/POST \/messages/, () => (fail ? { status: 500, body: { error: { message: 'Erro interno' } } } : { status: 201, body: { conversation: direct(), message: msg({ id: 'r1', senderId: ME.id, content: 'via rest' }) } })],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    app.$('message-input').value = 'via rest';
    app.submit('message-form');
    await app.settle();
    expect(app.$('message-input').value).toBe('via rest');
    expect(app.$('toast').textContent).toBe('Erro interno');

    fail = false;
    app.submit('message-form');
    await app.settle();
    expect(app.$('message-input').value).toBe('');
    expect(app.msgs()).toHaveLength(1);
    expect(app.msgs()[0].classList.contains('mine')).toBe(true);
  });
});

describe('status e ações pessoais da conversa', () => {
  test('1:1 mostra o status online da outra pessoa no cabeçalho', async () => {
    const app = await boot(loggedIn([direct()], [
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
      [/^GET \/presence\/users\//, () => ({ body: { status: { userId: BOB.id, online: true, lastSeen: '2026-01-01T10:00:00.000Z' } } })],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.$('active-conv-status').textContent).toBe('Online');
    expect(app.$('active-conv-status').classList.contains('online')).toBe(true);
  });

  test('limpar conversa chama a API, mantém a conversa e recarrega o histórico filtrado', async () => {
    let clearCalls = 0;
    const app = await boot(loggedIn([direct()], [
      [/messages\?limit=100/, () => ({ body: { messages: [msg({ content: 'antes' })] } })],
      [/^GET \/presence\/users\//, () => ({ body: { status: { userId: BOB.id, online: false, lastSeen: '2026-01-01T10:00:00.000Z' } } })],
      [/POST \/conversations\/c-direct\/clear/, () => { clearCalls += 1; return { body: { state: { clearedAt: '2026-01-01T11:00:00.000Z' } } }; }],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    expect(app.msgs()).toHaveLength(1);
    app.click(app.$('btn-conversation-actions'));
    app.click(app.$('btn-clear-conversation'));
    await app.settle();
    expect(clearCalls).toBe(1);
    expect(app.convItems()).toHaveLength(1);
    expect(app.$('messages-box').textContent).toBe('');
  });

  test('apagar conversa chama DELETE e remove somente a conversa da lista local', async () => {
    const app = await boot(loggedIn([direct()], [
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
      [/^GET \/presence\/users\//, () => ({ body: { status: { userId: BOB.id, online: false, lastSeen: null } } })],
      [/DELETE \/conversations\/c-direct\/me/, () => ({ body: { state: { hiddenAt: '2026-01-01T11:00:00.000Z', clearedAt: null } } })],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    app.click(app.$('btn-conversation-actions'));
    app.click(app.$('btn-hide-conversation'));
    await app.settle();
    expect(app.calls).toContain('DELETE /conversations/c-direct/me');
    expect(app.convItems()).toHaveLength(0);
    expect(app.$('active-conv-title').textContent).toBe('Selecione uma conversa');
  });
});

describe('contatos — aba estilo Telegram', () => {
  test('abre a aba Contatos, lista usuários da plataforma e mostra status', async () => {
    const users = [BOB, { id: '33333333-3333-4333-8333-333333333333', username: 'carol' }];
    const app = await boot(loggedIn([], [
      [/^GET \/users/, () => ({ body: { users, pagination: { total: users.length } } })],
      [/^GET \/presence\/users\/22222222/, () => ({ body: { status: { userId: BOB.id, online: true, lastSeen: T } } })],
      [/^GET \/presence\/users\/33333333/, () => ({ body: { status: { userId: '33333333-3333-4333-8333-333333333333', online: false, lastSeen: T } } })],
    ]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    const rows = [...app.document.querySelectorAll('#contacts-list .contact-row')];
    expect(rows).toHaveLength(2);
    expect(app.$('contacts-list').textContent).toContain('bob');
    expect(app.$('contacts-list').textContent).toContain('carol');
    expect(rows[0].querySelector('.status-line').textContent.toLowerCase()).toContain('online');
    expect(app.$('contacts-count').textContent).toBe('2');
  });

  test('busca contatos sem fazer nova chamada ao servidor', async () => {
    const app = await boot(loggedIn([], [[/^GET \/users/, () => ({ body: { users: [BOB, { id: '33333333-3333-4333-8333-333333333333', username: 'carol' }], pagination: { total: 2 } } })]]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    const before = app.calls.filter((c) => c.startsWith('GET /users')).length;
    app.$('sidebar-search').value = 'bob';
    app.$('sidebar-search').dispatchEvent(new app.window.Event('input', { bubbles: true }));
    expect(app.$('contacts-list').textContent).toContain('bob');
    expect(app.$('contacts-list').textContent).not.toContain('carol');
    expect(app.calls.filter((c) => c.startsWith('GET /users')).length).toBe(before);
  });

  test('clicar em contato abre a conversa existente sem criar nova', async () => {
    const app = await boot(loggedIn([direct()], [
      [/^GET \/presence\/users\//, () => ({ body: { status: { userId: BOB.id, online: true, lastSeen: T } } })],
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
      [/^GET \/users/, () => ({ body: { users: [BOB], pagination: { total: 1 } } })],
    ]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    app.click(app.document.querySelector('#contacts-list .contact-row'));
    await app.settle();
    expect(app.$('active-conv-title').textContent).toBe('bob');
    expect(app.calls.some((c) => c.startsWith('POST /conversations/direct'))).toBe(false);
  });

  test('contato novo chama endpoint para abrir conversa vazia e seleciona a conversa', async () => {
    const newConv = direct('new-direct');
    const app = await boot(loggedIn([], [
      [/^GET \/users/, () => ({ body: { users: [BOB], pagination: { total: 1 } } })],
      [/^GET \/presence\/users\//, () => ({ body: { status: { userId: BOB.id, online: false, lastSeen: T } } })],
      [/^POST \/conversations\/direct/, () => ({ body: { conversation: newConv } })],
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
    ]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    app.click(app.document.querySelector('#contacts-list .contact-row'));
    await app.settle();
    expect(app.calls).toContain('POST /conversations/direct');
    expect(app.$('active-conv-title').textContent).toBe('bob');
  });
});

describe('tema e seleção de contatos', () => {
  test('tema claro é o padrão e alterna para escuro com persistência', async () => {
    const app = await boot();
    expect(app.window.document.body.classList.contains('theme-dark')).toBe(false);
    app.click(app.$('btn-theme'));
    expect(app.window.document.body.classList.contains('theme-dark')).toBe(true);
    expect(app.window.localStorage.getItem('chat_theme')).toBe('dark');
    app.click(app.$('btn-theme'));
    expect(app.window.document.body.classList.contains('theme-dark')).toBe(false);
    expect(app.window.localStorage.getItem('chat_theme')).toBe('light');
  });
});

describe('seletor de usuários e grupos', () => {
  const mkUsers = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(from + i).padStart(12, '0')}`, username: `user${from + i}` }));

  test('lista TODOS os usuários paginando (limite de 100 por página) e exclui o próprio', async () => {
    const all = [...mkUsers(149), ME];
    const app = await boot(loggedIn([], [[/^GET \/users/, (url) => {
      const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
      return { body: { users: all.slice(offset, offset + 100), pagination: { total: all.length } } };
    }]]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    expect(app.calls.filter((c) => c.startsWith('GET /users'))).toHaveLength(2);
    expect(app.$('contacts-list').querySelectorAll('.contact-row')).toHaveLength(149);
  });

  test('Novo grupo reutiliza o mesmo seletor de contatos e permite buscar', async () => {
    const app = await boot(loggedIn([], [[/^GET \/users/, () => ({ body: { users: [{ id: BOB.id, username: 'bob' }, { id: '33333333-3333-4333-8333-333333333333', username: 'carol' }], pagination: { total: 2 } } })]]));
    await app.settle();
    app.click(app.$('btn-new-group'));
    await app.settle();
    expect(app.$('contacts-panel').classList.contains('hidden')).toBe(false);
    expect(app.$('btn-select-contacts').textContent).toBe('Cancelar');
    expect(app.$('contacts-list').querySelectorAll('.contact-row')).toHaveLength(2);
  });

  test('criar grupo usa os contatos selecionados e então pede apenas o nome', async () => {
    let body;
    const app = await boot(loggedIn([], [
      [/^GET \/users/, () => ({ body: { users: [{ id: BOB.id, username: 'bob' }], pagination: { total: 1 } } })],
      [/POST \/groups/, (u, o) => { body = JSON.parse(o.body); return { status: 201, body: { group: group('gNovo', 'Equipe') } }; }],
      [/conversations\/gNovo\/messages/, () => ({ body: { messages: [] } })],
    ]));
    await app.settle();
    app.click(app.$('btn-new-group'));
    await app.settle();
    app.click(app.document.querySelector('#contacts-list .contact-row'));
    expect(app.$('contacts-selection-count').textContent).toBe('1 selecionado');
    expect(app.$('btn-broadcast').textContent).toBe('👥');
    app.click(app.$('btn-broadcast'));
    expect(app.$('modal-group').hasAttribute('open')).toBe(true);
    expect(app.$('group-selected-members').textContent).toContain('bob');
    app.$('group-name-input').value = '  Equipe  ';
    app.submit('form-group');
    await app.settle();
    expect(body).toEqual({ name: 'Equipe', members: [{ id: BOB.id, username: 'bob' }] });
    expect(app.$('active-conv-title').textContent).toBe('# Equipe');
    expect(app.$('modal-group').hasAttribute('open')).toBe(false);
  });

  test('erro ao criar grupo aparece DENTRO do modal (que continua aberto)', async () => {
    const app = await boot(loggedIn([], [
      [/^GET \/users/, () => ({ body: { users: [BOB], pagination: { total: 1 } } })],
      [/POST \/groups/, () => ({ status: 400, body: { error: { message: 'Nome muito curto' } } })],
    ]));
    await app.settle();
    app.click(app.$('btn-new-group'));
    await app.settle();
    app.click(app.document.querySelector('#contacts-list .contact-row'));
    app.click(app.$('btn-broadcast'));
    await app.settle();
    app.$('group-name-input').value = 'x';
    app.submit('form-group');
    await app.settle();
    expect(app.$('modal-group').querySelector('.modal-error').textContent).toBe('Nome muito curto');
    expect(app.$('modal-group').hasAttribute('open')).toBe(true);
  });

  test('botão + abre a aba Contatos em vez de abrir um modal', async () => {
    const app = await boot(loggedIn([], [[/^GET \/users/, () => ({ body: { users: [BOB], pagination: { total: 1 } } })]]));
    await app.settle();
    app.click(app.$('btn-new-direct'));
    await app.settle();
    expect(app.$('contacts-panel').classList.contains('hidden')).toBe(false);
    expect(app.$('conversations-panel').classList.contains('hidden')).toBe(true);
  });

  test('Selecionar ativa caixas de seleção visualmente e mostra a contagem', async () => {
    const app = await boot(loggedIn([], [[/^GET \/users/, () => ({ body: { users: [BOB], pagination: { total: 1 } } })]]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    app.click(app.$('btn-select-contacts'));
    expect(app.$('contacts-selection-bar').classList.contains('hidden')).toBe(false);
    const row = app.document.querySelector('#contacts-list .contact-row');
    expect(row.querySelector('input[type=checkbox]')).not.toBeNull();
    app.click(row);
    expect(app.$('contacts-selection-count').textContent).toBe('1 selecionado');
    expect(app.document.querySelector('#contacts-list .contact-row').classList.contains('selected')).toBe(true);
    expect(app.$('btn-broadcast').disabled).toBe(false);
  });

  test('megafone envia mensagem 1:N para os contatos selecionados', async () => {
    const bodies = [];
    const carol = { id: '33333333-3333-4333-8333-333333333333', username: 'carol' };
    const app = await boot(loggedIn([], [
      [/^GET \/users/, () => ({ body: { users: [BOB, carol], pagination: { total: 2 } } })],
      [/^POST \/messages/, (u, o) => { bodies.push(JSON.parse(o.body)); return { status: 201, body: { deliveries: [
        { conversation: direct('d1'), message: msg({ conversationId: 'd1', senderId: ME.id, senderUsername: ME.username }) },
        { conversation: direct('d2', carol), message: msg({ id: 'm2', conversationId: 'd2', senderId: ME.id, senderUsername: ME.username }) },
      ] } }; }],
      [/^GET \/conversations$/, () => ({ body: { conversations: [] } })],
    ]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    app.click(app.$('btn-select-contacts'));
    let rows = [...app.document.querySelectorAll('#contacts-list .contact-row')];
    app.click(rows[0]);
    rows = [...app.document.querySelectorAll('#contacts-list .contact-row')];
    app.click(rows[1]);
    app.click(app.$('btn-broadcast'));
    expect(app.$('modal-broadcast').hasAttribute('open')).toBe(true);
    app.$('broadcast-message').value = 'aviso importante';
    app.submit('form-broadcast');
    await app.settle();
    expect(bodies[0].recipients).toEqual([
      { id: BOB.id, username: 'bob' },
      { id: carol.id, username: 'carol' },
    ]);
    expect(app.$('modal-broadcast').hasAttribute('open')).toBe(false);
  });

  test('gerenciar grupo: admin vê "Remover" para os outros; membro comum só vê "Sair do grupo"', async () => {
    for (const [role, expected] of [['admin', ['Sair do grupo', 'Remover']], ['member', ['Sair do grupo']]]) {
      const app = await boot(loggedIn([group('g1', 'SD', role)], [
        [/messages\?limit=100/, () => ({ body: { messages: [] } })],
        [/^GET \/users/, () => ({ body: { users: [], pagination: { total: 0 } } })],
      ]));
      await app.settle();
      app.click(app.convItems()[0]);
      await app.settle();
      app.click(app.$('btn-manage-group'));
      await app.settle();
      const buttons = [...app.$('current-group-members').querySelectorAll('button')].map((b) => b.textContent);
      expect(buttons.sort()).toEqual([...expected].sort());
    }
  });

  test('sair do grupo chama DELETE do próprio id e remove a conversa da lista', async () => {
    const app = await boot(loggedIn([group('g1', 'SD', 'member')], [
      [/messages\?limit=100/, () => ({ body: { messages: [] } })],
      [/^GET \/users/, () => ({ body: { users: [], pagination: { total: 0 } } })],
      [/DELETE \/groups\/g1\/members\//, () => ({ body: { group: { ...group('g1'), members: [member(BOB, 'admin')] } } })],
    ]));
    await app.settle();
    app.click(app.convItems()[0]);
    await app.settle();
    app.click(app.$('btn-manage-group'));
    await app.settle();
    app.click(app.$('current-group-members').querySelector('button'));
    await app.settle();
    expect(app.calls).toContain(`DELETE /groups/g1/members/${ME.id}`);
    expect(app.convItems()).toHaveLength(0);
  });
});

describe('perfil e CRUD da conta', () => {
  test('abre perfil, mostra dados atuais e permite atualizar username', async () => {
    const app = await boot(loggedIn([], [
      [/PATCH \/users\/me/, () => ({ body: { token: 'novo-token', tokenType: 'Bearer', expiresIn: 3600, user: { ...ME, username: 'alice_nova', email: 'alice@example.com', avatarUrl: null } } })],
    ]));
    await app.settle();
    app.click(app.$('btn-profile'));
    expect(app.$('modal-profile').hasAttribute('open')).toBe(true);
    expect(app.$('profile-username').value).toBe('alice');
    app.$('profile-username').value = 'alice_nova';
    app.$('profile-current-password').value = 'senha1234';
    app.submit('form-profile');
    await app.settle();
    expect(app.$('current-user-name').textContent).toBe('alice_nova');
    expect(app.window.localStorage.getItem('chat_token')).toBe('novo-token');
  });

  test('exclusão exige a palavra EXCLUIR e encerra a sessão', async () => {
    const app = await boot(loggedIn([], [[/DELETE \/users\/me/, () => ({ body: { deleted: true } })]]));
    await app.settle();
    app.click(app.$('btn-profile'));
    app.click(app.$('btn-delete-account'));
    app.$('delete-account-password').value = 'senha1234';
    app.$('delete-account-confirm').value = 'excluir';
    app.submit('form-delete-account');
    await app.settle();
    expect(app.$('auth-view').classList.contains('hidden')).toBe(false);
    expect(app.window.localStorage.getItem('chat_token')).toBeNull();
  });

  test('avatar público é usado quando o contato possui foto', async () => {
    const bob = { ...BOB, avatarUrl: '/users/22222222-2222-4222-8222-222222222222/avatar?v=1' };
    const app = await boot(loggedIn([], [[/^GET \/users\?limit=100/, () => ({ body: { users: [bob], pagination: { total: 1 } } })]]));
    await app.settle();
    app.click(app.$('nav-contacts'));
    await app.settle();
    expect(app.$('contacts-list').querySelector('.avatar-image')).not.toBeNull();
  });
});
