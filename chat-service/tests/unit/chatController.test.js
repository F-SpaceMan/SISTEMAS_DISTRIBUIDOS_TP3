const { createChatController } = require('../../src/controllers/chatController');

describe('chatController', () => {
  test('openDirectConversation cria/reutiliza conversa 1:1', async () => {
    const conversation = { id: 'c1', type: 'direct', members: [] };
    const chatService = {
      openDirectConversation: jest.fn().mockResolvedValue(conversation),
    };
    const controller = createChatController({ chatService, presence: {} });
    const json = jest.fn();

    await controller.openDirectConversation(
      { user: { id: '11111111-1111-4111-8111-111111111111', username: 'alice' }, body: { recipient: { id: '22222222-2222-4222-8222-222222222222', username: 'bob' } } },
      { status: jest.fn().mockReturnValue({ json }) },
      jest.fn(),
    );

    expect(chatService.openDirectConversation).toHaveBeenCalledWith(expect.objectContaining({
      sender: expect.objectContaining({ username: 'alice' }),
      recipient: expect.objectContaining({ username: 'bob' }),
    }));
    expect(json).toHaveBeenCalledWith({ conversation });
  });

  test('getPresenceStatus retorna o estado produzido pelo serviço de presença', async () => {
    const presence = {
      getStatus: jest.fn().mockResolvedValue({
        userId: '22222222-2222-4222-8222-222222222222',
        online: true,
        lastSeen: '2026-11-30T04:00:00.000Z',
      }),
    };
    const chatService = {};
    const controller = createChatController({ chatService, presence });
    const req = { params: { userId: '22222222-2222-4222-8222-222222222222' } };
    const json = jest.fn();
    const res = { json };
    const next = jest.fn();

    await controller.getPresenceStatus(req, res, next);

    expect(presence.getStatus).toHaveBeenCalledWith(req.params.userId);
    expect(json).toHaveBeenCalledWith({
      status: expect.objectContaining({ userId: req.params.userId, online: true }),
    });
    expect(next).not.toHaveBeenCalled();
  });

  test('getPresenceStatus encaminha erro do Redis para o middleware', async () => {
    const error = new Error('redis indisponível');
    const presence = { getStatus: jest.fn().mockRejectedValue(error) };
    const controller = createChatController({ chatService: {}, presence });
    const next = jest.fn();

    await controller.getPresenceStatus(
      { params: { userId: '22222222-2222-4222-8222-222222222222' } },
      { json: jest.fn() },
      next,
    );

    expect(next).toHaveBeenCalledWith(error);
  });
});
