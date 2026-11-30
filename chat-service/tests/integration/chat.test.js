const http = require('http');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const WebSocket = require('ws');
const { loadConfig } = require('../../src/config');
const { createApp } = require('../../src/app');
const { attachWebSocket } = require('../../src/websocket/wsServer');
const { InMemoryChatRepository } = require('../../src/repositories/inMemoryChatRepository');
const { createInMemoryPubSub } = require('../../src/services/pubsubService');
const { createInMemoryPresence } = require('../../src/services/presenceService');

const config = loadConfig({ NODE_ENV: 'test', JWT_SECRET: 'test-secret' });
const sign = (u) => jwt.sign({ username: u.username }, 'test-secret', { subject: u.id, issuer: 'auth-service' });

const alice = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const bob = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };
const carol = { id: '33333333-3333-4333-8333-333333333333', username: 'carol' };

describe('Chat distribuído (1:1, 1:N, grupos, histórico e multi-réplica WS)', () => {
  test('mensagem 1:1, histórico e bloqueio de acesso não autorizado', async () => {
    const repo = new InMemoryChatRepository();
    const pubsub = createInMemoryPubSub();
    const { app } = createApp({ config, chatRepository: repo, pubsub });

    const res = await request(app)
      .post('/messages')
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ recipient: bob, content: 'Oi Bob!' });

    expect(res.status).toBe(201);
    const convId = res.body.conversation.id;

    const hist = await request(app)
      .get(`/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sign(bob)}`);
    expect(hist.status).toBe(200);
    expect(hist.body.messages).toHaveLength(1);
    expect(hist.body.messages[0].content).toBe('Oi Bob!');

    const denied = await request(app)
      .get(`/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sign(carol)}`);
    expect(denied.status).toBe(403);
  });

  test('envio 1:N cria conversas individuais para cada destinatário', async () => {
    const repo = new InMemoryChatRepository();
    const pubsub = createInMemoryPubSub();
    const { app } = createApp({ config, chatRepository: repo, pubsub });

    const res = await request(app)
      .post('/messages')
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ recipients: [bob, carol], content: 'Aviso geral' });

    expect(res.status).toBe(201);
    expect(res.body.deliveries).toHaveLength(2);
  });

  test('criação de grupo, adição/remoção de membros', async () => {
    const repo = new InMemoryChatRepository();
    const pubsub = createInMemoryPubSub();
    const { app } = createApp({ config, chatRepository: repo, pubsub });

    const grp = await request(app)
      .post('/groups')
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ name: 'Sistemas Distribuídos', members: [bob] });

    expect(grp.status).toBe(201);
    const gid = grp.body.group.id;

    const added = await request(app)
      .post(`/groups/${gid}/members`)
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ members: [carol] });
    expect(added.body.group.members).toHaveLength(3);

    const removed = await request(app)
      .delete(`/groups/${gid}/members/${bob.id}`)
      .set('Authorization', `Bearer ${sign(alice)}`);
    expect(removed.body.group.members).toHaveLength(2);
  });

  test('status online é visível mesmo quando o usuário está conectado em outra réplica', async () => {
    const repo = new InMemoryChatRepository();
    const pubsub = createInMemoryPubSub();
    const presence = createInMemoryPresence();
    const r1 = createApp({ config, chatRepository: repo, pubsub, presence, instanceId: 'chat-1' });
    const r2 = createApp({ config, chatRepository: repo, pubsub, presence, instanceId: 'chat-2' });
    const s1 = http.createServer(r1.app);
    const s2 = http.createServer(r2.app);
    attachWebSocket({ server: s1, jwtConfig: config.jwt, chatService: r1.chatService, pubsub, presence, instanceId: 'chat-1' });
    attachWebSocket({ server: s2, jwtConfig: config.jwt, chatService: r2.chatService, pubsub, presence, instanceId: 'chat-2' });
    await new Promise((r) => s1.listen(0, r));
    await new Promise((r) => s2.listen(0, r));
    const wsBob = new WebSocket(`ws://127.0.0.1:${s2.address().port}/ws?token=${sign(bob)}`);
    await new Promise((resolve) => wsBob.once('message', resolve));

    const status = await request(r1.app)
      .get(`/presence/users/${bob.id}/status`)
      .set('Authorization', `Bearer ${sign(alice)}`);
    expect(status.status).toBe(200);
    expect(status.body.status).toMatchObject({ userId: bob.id, online: true });

    wsBob.close();
    s1.close();
    s2.close();
  });

  test('limpar e apagar conversa são estados privados; outro participante continua vendo a conversa', async () => {
    const repo = new InMemoryChatRepository();
    const pubsub = createInMemoryPubSub();
    const { app } = createApp({ config, chatRepository: repo, pubsub });
    const created = await request(app)
      .post('/messages')
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ recipient: bob, content: 'antes' });
    const convId = created.body.conversation.id;

    const clear = await request(app)
      .post(`/conversations/${convId}/clear`)
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({});
    expect(clear.status).toBe(200);

    const aliceHistory = await request(app)
      .get(`/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sign(alice)}`);
    const bobHistory = await request(app)
      .get(`/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sign(bob)}`);
    expect(aliceHistory.body.messages).toHaveLength(0);
    expect(bobHistory.body.messages).toHaveLength(1);

    const hidden = await request(app)
      .delete(`/conversations/${convId}/me`)
      .set('Authorization', `Bearer ${sign(alice)}`);
    expect(hidden.status).toBe(200);
    expect((await request(app).get('/conversations').set('Authorization', `Bearer ${sign(alice)}`)).body.conversations).toHaveLength(0);
    expect((await request(app).get('/conversations').set('Authorization', `Bearer ${sign(bob)}`)).body.conversations).toHaveLength(1);
  });

  test('entrega em tempo real entre duas réplicas WebSocket distintas via Pub/Sub', async () => {
    const sharedRepo = new InMemoryChatRepository();
    const sharedPubSub = createInMemoryPubSub();

    const r1 = createApp({ config, chatRepository: sharedRepo, pubsub: sharedPubSub, instanceId: 'chat-1' });
    const r2 = createApp({ config, chatRepository: sharedRepo, pubsub: sharedPubSub, instanceId: 'chat-2' });

    const s1 = http.createServer(r1.app);
    const s2 = http.createServer(r2.app);
    attachWebSocket({ server: s1, jwtConfig: config.jwt, chatService: r1.chatService, pubsub: sharedPubSub, instanceId: 'chat-1' });
    attachWebSocket({ server: s2, jwtConfig: config.jwt, chatService: r2.chatService, pubsub: sharedPubSub, instanceId: 'chat-2' });

    await new Promise((r) => s1.listen(0, r));
    await new Promise((r) => s2.listen(0, r));
    const port1 = s1.address().port;
    const port2 = s2.address().port;

    const wsAlice = new WebSocket(`ws://127.0.0.1:${port1}/ws?token=${sign(alice)}`);
    const wsBob = new WebSocket(`ws://127.0.0.1:${port2}/ws?token=${sign(bob)}`);

    await Promise.all([
      new Promise((r) => wsAlice.once('message', r)),
      new Promise((r) => wsBob.once('message', r)),
    ]);

    const receivedByBob = new Promise((resolve) => {
      wsBob.on('message', (raw) => {
        const evt = JSON.parse(raw.toString());
        if (evt.type === 'message_received') resolve(evt);
      });
    });

    wsAlice.send(JSON.stringify({ type: 'message', recipient: bob, content: 'Cross-replica!' }));
    const evt = await receivedByBob;

    expect(evt.message.content).toBe('Cross-replica!');
    expect(evt.message.senderUsername).toBe('alice');

    wsAlice.close();
    wsBob.close();
    s1.close();
    s2.close();
  });
});
