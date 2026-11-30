const { createChatService } = require('../../src/services/chatService');
const { InMemoryChatRepository } = require('../../src/repositories/inMemoryChatRepository');
const { createInMemoryPubSub } = require('../../src/services/pubsubService');

const alice = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const bob = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };
const carol = { id: '33333333-3333-4333-8333-333333333333', username: 'carol' };
const dave = { id: '44444444-4444-4444-8444-444444444444', username: 'dave' };

function setup(overrides = {}) {
  const repo = new InMemoryChatRepository();
  const pubsub = { ...createInMemoryPubSub(), ...overrides.pubsub };
  const events = [];
  const rawPublish = pubsub.publish.bind(pubsub);
  pubsub.publish = jest.fn(async (t, p) => { events.push({ targets: t, payload: p }); return rawPublish(t, p); });
  if (overrides.pubsub?.publish) pubsub.publish = overrides.pubsub.publish;
  const logger = { error: jest.fn() };
  const service = createChatService({ chatRepository: repo, pubsub, logger });
  return { repo, pubsub, service, events, logger };
}

describe('chatService.openDirectConversation', () => {
  test('abre uma conversa 1:1 vazia e reutiliza a mesma conversa', async () => {
    const { service, repo } = setup();
    const first = await service.openDirectConversation({ sender: alice, recipient: bob });
    const second = await service.openDirectConversation({ sender: alice, recipient: bob });

    expect(first.type).toBe('direct');
    expect(first.members.map((m) => m.id).sort()).toEqual([alice.id, bob.id].sort());
    expect(second.id).toBe(first.id);
    expect(await repo.getMessages(first.id)).toHaveLength(0);
  });

  test('não permite abrir conversa consigo mesmo', async () => {
    const { service } = setup();
    await expect(service.openDirectConversation({ sender: alice, recipient: alice }))
      .rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });

  test('reabre para o usuário uma conversa que havia sido escondida', async () => {
    const { service, repo } = setup();
    const first = await service.openDirectConversation({ sender: alice, recipient: bob });
    await repo.hideConversation(first.id, alice.id);
    expect((await repo.getConversationUserState(first.id, alice.id)).hiddenAt).not.toBeNull();

    await service.openDirectConversation({ sender: alice, recipient: bob });
    expect((await repo.getConversationUserState(first.id, alice.id)).hiddenAt).toBeNull();
  });
});

describe('chatService.sendMessage — 1:1', () => {
  test('persiste a mensagem e publica para remetente e destinatário', async () => {
    const { service, repo, events } = setup();
    const { conversation, message } = await service.sendMessage({ sender: alice, recipient: bob, content: 'oi' });

    expect(message).toMatchObject({ content: 'oi', senderId: alice.id, senderUsername: 'alice', conversationId: conversation.id });
    expect(await repo.getMessages(conversation.id)).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0].targets.sort()).toEqual([alice.id, bob.id].sort());
    expect(events[0].payload).toMatchObject({ type: 'message_received', message: { content: 'oi' } });
  });

  test('reutiliza a mesma conversa entre o mesmo par, em qualquer direção', async () => {
    const { service } = setup();
    const a = await service.sendMessage({ sender: alice, recipient: bob, content: '1' });
    const b = await service.sendMessage({ sender: bob, recipient: alice, content: '2' });
    expect(b.conversation.id).toBe(a.conversation.id);
  });

  test('rejeita mensagem para si mesmo (não pode cair em conversa alheia)', async () => {
    const { service, repo } = setup();
    await expect(service.sendMessage({ sender: alice, recipient: alice, content: 'eu' }))
      .rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(repo.messages).toHaveLength(0);
  });

  test('envio por conversationId exige existir (404) e ser membro (403)', async () => {
    const { service } = setup();
    await expect(service.sendMessage({ sender: alice, conversationId: 'nao-existe', content: 'x' }))
      .rejects.toMatchObject({ status: 404 });
    const { conversation } = await service.sendMessage({ sender: alice, recipient: bob, content: 'oi' });
    await expect(service.sendMessage({ sender: carol, conversationId: conversation.id, content: 'intruso' }))
      .rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  test('falha do Pub/Sub NÃO falha o envio: a mensagem já está persistida', async () => {
    const publish = jest.fn().mockRejectedValue(new Error('redis fora'));
    const { service, repo, logger } = setup({ pubsub: { publish } });
    const res = await service.sendMessage({ sender: alice, recipient: bob, content: 'resiliente' });
    expect(res.message.content).toBe('resiliente');
    expect(repo.messages).toHaveLength(1);
    expect(logger.error).toHaveBeenCalled();
  });

  test('erro do banco ao salvar propaga e nada é publicado', async () => {
    const { service, repo, pubsub } = setup();
    repo.saveMessage = jest.fn().mockRejectedValue(new Error('db caiu'));
    await expect(service.sendMessage({ sender: alice, recipient: bob, content: 'x' })).rejects.toThrow('db caiu');
    expect(pubsub.publish).not.toHaveBeenCalled();
  });
});

describe('chatService.sendMessage — 1:N', () => {
  test('cria uma conversa 1:1 por destinatário, ignora o próprio remetente e duplicados', async () => {
    const { service, events } = setup();
    const { deliveries } = await service.sendMessage({
      sender: alice, recipients: [bob, carol, alice, bob], content: 'aviso',
    });
    expect(deliveries).toHaveLength(2);
    expect(new Set(deliveries.map((d) => d.conversation.id)).size).toBe(2);
    expect(events).toHaveLength(2);
  });

  test('lista contendo só o próprio remetente é erro de validação', async () => {
    const { service } = setup();
    await expect(service.sendMessage({ sender: alice, recipients: [alice], content: 'x' }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('chatService — grupos', () => {
  test('createGroup: criador é admin, membros entram e todos são notificados', async () => {
    const { service, events } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob, carol] });
    expect(g.type).toBe('group');
    expect(g.members.find((m) => m.id === alice.id).role).toBe('admin');
    expect(g.members).toHaveLength(3);
    expect(events[0].payload.type).toBe('group_created');
    expect(events[0].targets.sort()).toEqual([alice.id, bob.id, carol.id].sort());
  });

  test('mensagem de grupo chega a todos os membros e é persistida', async () => {
    const { service, events, repo } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob, carol] });
    events.length = 0;
    await service.sendMessage({ sender: bob, conversationId: g.id, content: 'olá grupo' });
    expect(events[0].targets.sort()).toEqual([alice.id, bob.id, carol.id].sort());
    expect(await repo.getMessages(g.id)).toHaveLength(1);
  });

  test('addGroupMembers: só membro adiciona; conversa 1:1 não é grupo (404)', async () => {
    const { service } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob] });
    await expect(service.addGroupMembers({ groupId: g.id, requesterId: carol.id, members: [dave] }))
      .rejects.toMatchObject({ status: 403 });
    const updated = await service.addGroupMembers({ groupId: g.id, requesterId: bob.id, members: [dave] });
    expect(updated.members.map((m) => m.id)).toContain(dave.id);

    const { conversation } = await service.sendMessage({ sender: alice, recipient: bob, content: 'x' });
    await expect(service.addGroupMembers({ groupId: conversation.id, requesterId: alice.id, members: [dave] }))
      .rejects.toMatchObject({ status: 404 });
  });

  test('addGroupMembers é idempotente para quem já é membro', async () => {
    const { service } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob] });
    const updated = await service.addGroupMembers({ groupId: g.id, requesterId: alice.id, members: [bob] });
    expect(updated.members).toHaveLength(2);
  });

  test('removeGroupMember: admin remove outros; membro comum NÃO remove outro, mas pode sair', async () => {
    const { service, events } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob, carol] });

    await expect(service.removeGroupMember({ groupId: g.id, requesterId: bob.id, targetUserId: carol.id }))
      .rejects.toMatchObject({ status: 403 });

    const afterAdmin = await service.removeGroupMember({ groupId: g.id, requesterId: alice.id, targetUserId: carol.id });
    expect(afterAdmin.members.map((m) => m.id)).not.toContain(carol.id);
    // o removido também recebe o evento (para a UI dele fechar a conversa)
    const left = events.find((e) => e.payload.type === 'user_left');
    expect(left.targets).toContain(carol.id);

    const afterLeave = await service.removeGroupMember({ groupId: g.id, requesterId: bob.id, targetUserId: bob.id });
    expect(afterLeave.members.map((m) => m.id)).toEqual([alice.id]);
  });

  test('removeGroupMember: alvo inexistente → 404; solicitante de fora → 403', async () => {
    const { service } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [bob] });
    await expect(service.removeGroupMember({ groupId: g.id, requesterId: alice.id, targetUserId: dave.id }))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.removeGroupMember({ groupId: g.id, requesterId: dave.id, targetUserId: bob.id }))
      .rejects.toMatchObject({ status: 403 });
  });
});

describe('chatService — estado pessoal de conversa', () => {
  test('apagar conversa para mim exige ser membro e não apaga mensagens dos demais', async () => {
    const { service, repo } = setup();
    const { conversation } = await service.sendMessage({ sender: alice, recipient: bob, content: 'preservada' });

    const state = await service.hideConversation({ conversationId: conversation.id, userId: alice.id });
    expect(state.hiddenAt).toBeTruthy();
    expect(await repo.getMessages(conversation.id)).toHaveLength(1);
    expect(await service.listConversations(alice.id)).toHaveLength(0);
    expect(await service.listConversations(bob.id)).toHaveLength(1);

    await expect(service.hideConversation({ conversationId: 'nao-existe', userId: alice.id }))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.hideConversation({ conversationId: conversation.id, userId: carol.id }))
      .rejects.toMatchObject({ status: 403 });
  });

  test('nova mensagem faz conversa apagada reaparecer para o usuário', async () => {
    const { service } = setup();
    const first = await service.sendMessage({ sender: alice, recipient: bob, content: 'antiga' });
    await service.hideConversation({ conversationId: first.conversation.id, userId: alice.id });
    expect(await service.listConversations(alice.id)).toHaveLength(0);
    await service.sendMessage({ sender: bob, conversationId: first.conversation.id, content: 'nova' });
    const list = await service.listConversations(alice.id);
    expect(list).toHaveLength(1);
    expect(list[0].lastMessage.content).toBe('nova');
  });

  test('limpar grupo para mim afeta somente o membro que executou a ação', async () => {
    const { service } = setup();
    const group = await service.createGroup({ name: 'SD', creator: alice, members: [bob] });
    await service.sendMessage({ sender: bob, conversationId: group.id, content: 'mensagem do grupo' });
    await service.clearConversation({ conversationId: group.id, userId: alice.id });
    expect(await service.getHistory(group.id, alice.id, {})).toHaveLength(0);
    expect((await service.getHistory(group.id, bob.id, {}))[0].content).toBe('mensagem do grupo');
  });

  test('limpar conversa para mim mantém a conversa e filtra apenas o histórico daquele usuário', async () => {
    const { service, repo } = setup();
    const { conversation } = await service.sendMessage({ sender: alice, recipient: bob, content: 'antes' });
    const state = await service.clearConversation({ conversationId: conversation.id, userId: alice.id });
    expect(state.clearedAt).toBeTruthy();
    expect(await service.getHistory(conversation.id, alice.id, {})).toHaveLength(0);
    expect(await service.getHistory(conversation.id, bob.id, {})).toHaveLength(1);
    expect(await service.listConversations(alice.id)).toHaveLength(1);
    expect((await service.listConversations(alice.id))[0].lastMessage).toBeNull();

    await service.sendMessage({ sender: bob, conversationId: conversation.id, content: 'depois' });
    expect((await service.getHistory(conversation.id, alice.id, {})).map((m) => m.content)).toEqual(['depois']);
    expect(await repo.getMessages(conversation.id)).toHaveLength(2);
  });
});

describe('chatService — leitura', () => {
  test('histórico só para membros; grupo inexistente → 404', async () => {
    const { service } = setup();
    const { conversation } = await service.sendMessage({ sender: alice, recipient: bob, content: 'segredo' });
    expect(await service.getHistory(conversation.id, bob.id, {})).toHaveLength(1);
    await expect(service.getHistory(conversation.id, carol.id, {})).rejects.toMatchObject({ status: 403 });
    await expect(service.getHistory('nada', alice.id, {})).rejects.toMatchObject({ status: 404 });
  });

  test('listConversations devolve só as conversas do usuário e filtra por tipo', async () => {
    const { service } = setup();
    await service.sendMessage({ sender: alice, recipient: bob, content: 'oi' });
    await service.createGroup({ name: 'SD', creator: alice, members: [carol] });
    expect(await service.listConversations(alice.id)).toHaveLength(2);
    expect(await service.listConversations(alice.id, 'group')).toHaveLength(1);
    expect(await service.listConversations(bob.id)).toHaveLength(1);
    expect(await service.listConversations(dave.id)).toHaveLength(0);
  });

  test('getConversationDetails: 404 e 403', async () => {
    const { service } = setup();
    const g = await service.createGroup({ name: 'SD', creator: alice, members: [] });
    expect((await service.getConversationDetails(g.id, alice.id)).name).toBe('SD');
    await expect(service.getConversationDetails(g.id, bob.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.getConversationDetails('x', alice.id)).rejects.toMatchObject({ status: 404 });
  });
});
