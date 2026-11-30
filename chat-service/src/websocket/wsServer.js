const { WebSocketServer, WebSocket } = require('ws');
const { URL } = require('url');
const { verifyJwt } = require('../middlewares/authenticate');
const { sendMessageSchema } = require('../validators/schemas');
const { randomUUID } = require('crypto');

const DEFAULTS = {
  maxPayload: 64 * 1024, // frame maior que isto derruba a conexão (limite de abuso)
  authTimeoutMs: 5000, // socket sem autenticar é fechado
  heartbeatMs: 30000, // ping periódico; quem não responde com pong é encerrado
  maxConnectionsPerUser: 10,
};

function attachWebSocket({ server, jwtConfig, chatService, pubsub, presence = null, isUserDeleted = null, instanceId, options = {}, logger = console }) {
  const opts = { ...DEFAULTS, ...options };
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: opts.maxPayload });
  const localClients = new Map();

  const sendJson = (ws, obj) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  async function registerSocket(user, ws) {
    clearTimeout(ws.authTimer);
    ws.user = user;
    ws.connectionId = randomUUID();
    if (!localClients.has(user.id)) localClients.set(user.id, new Set());
    const set = localClients.get(user.id);
    set.add(ws);
    // Limite por usuário: descarta as conexões mais antigas (abas esquecidas, loops de reconexão).
    while (set.size > opts.maxConnectionsPerUser) {
      const oldest = set.values().next().value;
      set.delete(oldest);
      oldest.close(4008, 'Too many connections');
    }
    if (presence) {
      try {
        await presence.connect(user.id, ws.connectionId);
      } catch (err) {
        logger.error('[presence] falha ao registrar conexão:', err.message);
      }
    }
    sendJson(ws, { type: 'connected', user, instance: instanceId });
  }

  pubsub.onEvent(({ targetUserIds, payload }) => {
    const serialized = JSON.stringify(payload);
    for (const uid of targetUserIds || []) {
      const sockets = localClients.get(uid);
      if (!sockets) continue;
      for (const ws of sockets) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(serialized);
        } catch (err) {
          logger.error('[ws] falha ao enviar evento:', err.message);
        }
      }
    }
  });

  wss.on('connection', async (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
      if (ws.user && presence) {
        presence.touch(ws.user.id, ws.connectionId).catch((err) => logger.error('[presence] falha no heartbeat:', err.message));
      }
    });
    // Sem este listener, qualquer erro de socket (ex.: frame acima de maxPayload) derrubaria o processo.
    ws.on('error', (err) => logger.error('[ws] erro de socket:', err.message));

    let token = null;
    try {
      token = new URL(req.url, 'http://localhost').searchParams.get('token');
    } catch {
      /* URL inválida: trata como sem token */
    }

    if (token) {
      try {
        const user = verifyJwt(token, jwtConfig);
        if (isUserDeleted && await isUserDeleted(user.id)) throw new Error('ACCOUNT_DELETED');
        await registerSocket(user, ws);
      } catch (err) {
        const deleted = err?.message === 'ACCOUNT_DELETED';
        sendJson(ws, { type: 'error', code: deleted ? 'ACCOUNT_DELETED' : 'INVALID_TOKEN', message: deleted ? 'Esta conta foi excluída' : 'Token inválido' });
        ws.close(deleted ? 4003 : 4001, deleted ? 'Account deleted' : 'Unauthorized');
        return;
      }
    } else {
      ws.authTimer = setTimeout(() => {
        if (!ws.user) {
          sendJson(ws, { type: 'error', code: 'AUTH_TIMEOUT', message: 'Autenticação não recebida a tempo' });
          ws.close(4001, 'Unauthorized');
        }
      }, opts.authTimeoutMs);
      ws.authTimer.unref?.();
    }

    ws.on('message', async (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return sendJson(ws, { type: 'error', code: 'INVALID_JSON', message: 'JSON inválido' });
      }
      if (!data || typeof data !== 'object') {
        return sendJson(ws, { type: 'error', code: 'INVALID_JSON', message: 'JSON inválido' });
      }

      if (!ws.user) {
        if (data.type === 'auth' && typeof data.token === 'string') {
          try {
            const user = verifyJwt(data.token, jwtConfig);
            if (isUserDeleted && await isUserDeleted(user.id)) throw new Error('ACCOUNT_DELETED');
            await registerSocket(user, ws);
          } catch (err) {
            const deleted = err?.message === 'ACCOUNT_DELETED';
            sendJson(ws, { type: 'error', code: deleted ? 'ACCOUNT_DELETED' : 'INVALID_TOKEN', message: deleted ? 'Esta conta foi excluída' : 'Token inválido' });
            ws.close(deleted ? 4003 : 4001, deleted ? 'Account deleted' : 'Unauthorized');
          }
        } else {
          sendJson(ws, { type: 'error', code: 'UNAUTHENTICATED', message: 'Autentique-se primeiro' });
          ws.close(4001, 'Unauthorized');
        }
        return;
      }

      if (isUserDeleted && await isUserDeleted(ws.user.id)) {
        sendJson(ws, { type: 'error', code: 'ACCOUNT_DELETED', message: 'Esta conta foi excluída' });
        ws.close(4003, 'Account deleted');
        return;
      }

      if (data.type !== 'message') {
        return sendJson(ws, { type: 'error', code: 'UNKNOWN_TYPE', message: 'Tipo de evento desconhecido' });
      }

      const parsed = sendMessageSchema.safeParse(data);
      if (!parsed.success) {
        return sendJson(ws, {
          type: 'error',
          code: 'VALIDATION_ERROR',
          message: 'Payload inválido',
          clientMsgId: data.clientMsgId || null,
        });
      }
      try {
        const result = await chatService.sendMessage({ sender: ws.user, ...parsed.data });
        sendJson(ws, { type: 'message_sent', clientMsgId: data.clientMsgId || null, ...result });
      } catch (err) {
        sendJson(ws, {
          type: 'error',
          code: err.code || 'SEND_ERROR',
          message: err.status && err.status < 500 ? err.message : 'Falha ao enviar mensagem',
          clientMsgId: data.clientMsgId || null,
        });
      }
    });

    ws.on('close', () => {
      clearTimeout(ws.authTimer);
      if (ws.user && presence) {
        presence.disconnect(ws.user.id, ws.connectionId).catch((err) => logger.error('[presence] falha ao remover conexão:', err.message));
      }
      if (ws.user && localClients.has(ws.user.id)) {
        const set = localClients.get(ws.user.id);
        set.delete(ws);
        if (set.size === 0) localClients.delete(ws.user.id);
      }
    });
  });

  // Heartbeat: remove conexões "meio abertas" (rede caiu sem FIN) que de outra forma ficariam para sempre.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* socket já fechando */ }
    }
  }, opts.heartbeatMs);
  heartbeat.unref?.();
  wss.on('close', () => clearInterval(heartbeat));

  wss.localClients = localClients;
  return wss;
}

module.exports = { attachWebSocket, DEFAULTS };
