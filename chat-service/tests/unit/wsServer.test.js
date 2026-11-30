const http = require('http');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');
const { attachWebSocket } = require('../../src/websocket/wsServer');
const { createInMemoryPubSub } = require('../../src/services/pubsubService');
const { createInMemoryPresence } = require('../../src/services/presenceService');

const jwtConfig = { secret: 'ws-secret', issuer: 'auth-service' };
const alice = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const bob = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };
const tokenFor = (u, secret = jwtConfig.secret) => jwt.sign({ username: u.username }, secret, { subject: u.id, issuer: jwtConfig.issuer });

let server, wss, pubsub, presence, chatService, url;
const sockets = [];

async function start(options = {}) {
  pubsub = createInMemoryPubSub();
  presence = createInMemoryPresence();
  chatService = { sendMessage: jest.fn(async ({ content }) => ({ conversation: { id: 'c1' }, message: { id: 'm1', content } })) };
  server = http.createServer();
  wss = attachWebSocket({ server, jwtConfig, chatService, pubsub, presence, instanceId: 'test-1', options, logger: { error: jest.fn() } });
  await new Promise((r) => server.listen(0, r));
  url = `ws://127.0.0.1:${server.address().port}/ws`;
}

// Abre o socket e coleta mensagens desde o primeiro instante (evita perder o "connected").
function open(query = '') {
  const ws = new WebSocket(`${url}${query}`);
  ws.inbox = [];
  ws.closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.on('message', (raw) => ws.inbox.push(JSON.parse(raw.toString())));
  ws.on('error', () => {});
  sockets.push(ws);
  return ws;
}
const waitFor = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('timeout');
};
const nextOfType = (ws, type) => waitFor(() => ws.inbox.find((m) => m.type === type));
const waitForAsync = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout');
};

afterEach(async () => {
  sockets.splice(0).forEach((s) => s.terminate());
  wss?.close();
  await new Promise((r) => server?.close(r));
});

describe('autenticação do WebSocket', () => {
  beforeEach(() => start());

  test('token válido na query → "connected" com usuário e réplica', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    const msg = await nextOfType(ws, 'connected');
    expect(msg).toMatchObject({ user: alice, instance: 'test-1' });
  });

  test('token inválido → erro INVALID_TOKEN e fechamento 4001', async () => {
    const ws = open(`?token=${tokenFor(alice, 'segredo-errado')}`);
    expect((await nextOfType(ws, 'error')).code).toBe('INVALID_TOKEN');
    expect(await ws.closed).toBe(4001);
  });

  test('sem token: autentica depois com mensagem {type:"auth"}', async () => {
    const ws = open();
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'auth', token: tokenFor(bob) }));
    expect((await nextOfType(ws, 'connected')).user.id).toBe(bob.id);
  });

  test('sem token: enviar qualquer outra coisa → UNAUTHENTICATED e fechamento', async () => {
    const ws = open();
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'message', content: 'x' }));
    expect((await nextOfType(ws, 'error')).code).toBe('UNAUTHENTICATED');
    expect(await ws.closed).toBe(4001);
    expect(chatService.sendMessage).not.toHaveBeenCalled();
  });
});

describe('socket que nunca autentica', () => {
  test('é fechado após o timeout de autenticação (não fica ocupando conexão)', async () => {
    await start({ authTimeoutMs: 80 });
    const ws = open();
    expect((await nextOfType(ws, 'error')).code).toBe('AUTH_TIMEOUT');
    expect(await ws.closed).toBe(4001);
  });
});

describe('mensagens', () => {
  beforeEach(() => start());

  test('mensagem válida chama chatService com o remetente do TOKEN (não do payload) e confirma com clientMsgId', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    ws.send(JSON.stringify({ type: 'message', recipient: bob, content: 'oi', clientMsgId: 'k1', sender: { id: 'forjado' } }));
    const sent = await nextOfType(ws, 'message_sent');
    expect(sent.clientMsgId).toBe('k1');
    expect(chatService.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ sender: alice, content: 'oi' }));
  });

  test('payload inválido → VALIDATION_ERROR e o serviço não é chamado', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    ws.send(JSON.stringify({ type: 'message', content: '' }));
    expect((await nextOfType(ws, 'error')).code).toBe('VALIDATION_ERROR');
    expect(chatService.sendMessage).not.toHaveBeenCalled();
  });

  test('JSON inválido e tipo desconhecido geram erro sem fechar a conexão', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    ws.send('{nao é json');
    expect((await nextOfType(ws, 'error')).code).toBe('INVALID_JSON');
    ws.send(JSON.stringify({ type: 'dance' }));
    await waitFor(() => ws.inbox.find((m) => m.code === 'UNKNOWN_TYPE'));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  test('erro de negócio (4xx) devolve a mensagem; erro interno NÃO vaza detalhes', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    chatService.sendMessage.mockRejectedValueOnce(Object.assign(new Error('Acesso negado a esta conversa'), { status: 403, code: 'FORBIDDEN' }));
    ws.send(JSON.stringify({ type: 'message', recipient: bob, content: 'a', clientMsgId: 'k2' }));
    const e1 = await waitFor(() => ws.inbox.find((m) => m.code === 'FORBIDDEN'));
    expect(e1).toMatchObject({ message: 'Acesso negado a esta conversa', clientMsgId: 'k2' });

    chatService.sendMessage.mockRejectedValueOnce(new Error('connection refused 10.0.0.5:5432'));
    ws.send(JSON.stringify({ type: 'message', recipient: bob, content: 'b' }));
    const e2 = await waitFor(() => ws.inbox.find((m) => m.code === 'SEND_ERROR'));
    expect(e2.message).not.toContain('10.0.0.5');
  });

  test('frame maior que maxPayload fecha a conexão, mas o SERVIDOR sobrevive', async () => {
    await new Promise((r) => server.close(r)); // reinicia com limite pequeno
    wss.close();
    await start({ maxPayload: 256 });
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    ws.send('x'.repeat(2000));
    await ws.closed;
    const ws2 = open(`?token=${tokenFor(bob)}`);
    expect((await nextOfType(ws2, 'connected')).user.id).toBe(bob.id);
  });
});

describe('presença distribuída', () => {
  beforeEach(() => start());

  test('conectar e desconectar atualiza o status sem depender do mapa local de sockets', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    expect((await presence.getStatus(alice.id)).online).toBe(true);
    ws.close();
    await waitForAsync(async () => !(await presence.getStatus(alice.id)).online);
  });

  test('duas abas do mesmo usuário mantêm presença online até a última fechar', async () => {
    const a1 = open(`?token=${tokenFor(alice)}`);
    const a2 = open(`?token=${tokenFor(alice)}`);
    await Promise.all([nextOfType(a1, 'connected'), nextOfType(a2, 'connected')]);
    a1.close();
    await waitFor(() => a1.readyState === WebSocket.CLOSED);
    expect((await presence.getStatus(alice.id)).online).toBe(true);
    a2.close();
    await waitForAsync(async () => !(await presence.getStatus(alice.id)).online);
  });
});

describe('entrega em tempo real (Pub/Sub → sockets locais)', () => {
  beforeEach(() => start());

  test('evento vai só para os usuários-alvo, em todas as abas deles', async () => {
    const a1 = open(`?token=${tokenFor(alice)}`); const a2 = open(`?token=${tokenFor(alice)}`); const b = open(`?token=${tokenFor(bob)}`);
    await Promise.all([a1, a2, b].map((s) => nextOfType(s, 'connected')));
    await pubsub.publish([alice.id], { type: 'message_received', message: { content: 'só alice' } });
    await nextOfType(a1, 'message_received');
    await nextOfType(a2, 'message_received');
    await new Promise((r) => setTimeout(r, 60));
    expect(b.inbox.some((m) => m.type === 'message_received')).toBe(false);
  });

  test('socket fechado é removido do mapa local', async () => {
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    expect(wss.localClients.has(alice.id)).toBe(true);
    ws.close();
    await waitFor(() => !wss.localClients.has(alice.id));
  });

  test('limite de conexões por usuário descarta a mais antiga (4008)', async () => {
    await new Promise((r) => server.close(r)); wss.close();
    await start({ maxConnectionsPerUser: 2 });
    const s1 = open(`?token=${tokenFor(alice)}`); await nextOfType(s1, 'connected');
    const s2 = open(`?token=${tokenFor(alice)}`); await nextOfType(s2, 'connected');
    const s3 = open(`?token=${tokenFor(alice)}`); await nextOfType(s3, 'connected');
    expect(await s1.closed).toBe(4008);
    expect(wss.localClients.get(alice.id).size).toBe(2);
  });
});

describe('heartbeat', () => {
  test('cliente que não responde ao ping (sem pong) é encerrado pelo servidor', async () => {
    await start({ heartbeatMs: 60 });
    const ws = new WebSocket(`${url}?token=${tokenFor(alice)}`, { autoPong: false }); // simula conexão "morta"
    ws.on('error', () => {});
    ws.inbox = [];
    ws.on('message', (raw) => ws.inbox.push(JSON.parse(raw.toString())));
    sockets.push(ws);
    await nextOfType(ws, 'connected');
    await new Promise((r) => ws.on('close', r));
    await waitFor(() => wss.clients.size === 0);
  });

  test('cliente saudável (pong automático) permanece conectado', async () => {
    await start({ heartbeatMs: 60 });
    const ws = open(`?token=${tokenFor(alice)}`);
    await nextOfType(ws, 'connected');
    await new Promise((r) => setTimeout(r, 300));
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });
});
