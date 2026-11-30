const { forbidden, notFound, validationError } = require('../utils/errors');

function createChatService({ chatRepository, pubsub, logger = console }) {
  // A mensagem já está persistida quando publicamos: uma falha do Redis não pode
  // transformar um envio bem-sucedido em erro (o cliente reenviaria e duplicaria).
  async function safePublish(targets, payload) {
    try {
      await pubsub.publish(targets, payload);
    } catch (err) {
      logger.error('[pubsub] falha ao publicar evento (dado já persistido):', err.message);
    }
  }

  async function requireGroup(groupId) {
    const group = await chatRepository.getConversationById(groupId);
    if (!group || group.type !== 'group') throw notFound('Grupo não encontrado');
    return group;
  }

  return {
    async sendMessage({ sender, conversationId, recipient, recipients, content }) {
      if (recipients && recipients.length > 0) {
        const targets = [];
        const seen = new Set();
        for (const t of recipients) {
          if (t.id === sender.id || seen.has(t.id)) continue;
          seen.add(t.id);
          targets.push(t);
        }
        if (targets.length === 0) {
          throw validationError([{ field: 'recipients', message: 'Informe ao menos um destinatário diferente de você' }]);
        }
        const results = [];
        for (const target of targets) {
          const conv = await chatRepository.findOrCreateDirectConversation(sender, target);
          const msg = await chatRepository.saveMessage({
            conversationId: conv.id,
            senderId: sender.id,
            senderUsername: sender.username,
            content,
          });
          await safePublish([sender.id, target.id], { type: 'message_received', conversation: conv, message: msg });
          results.push({ conversation: conv, message: msg });
        }
        return { deliveries: results };
      }

      let conv;
      if (conversationId) {
        conv = await chatRepository.getConversationById(conversationId);
        if (!conv) throw notFound('Conversa não encontrada');
        if (!(await chatRepository.isMember(conversationId, sender.id))) throw forbidden();
      } else {
        if (recipient.id === sender.id) {
          throw validationError([{ field: 'recipient', message: 'Não é possível enviar mensagem para si mesmo' }]);
        }
        conv = await chatRepository.findOrCreateDirectConversation(sender, recipient);
      }

      const message = await chatRepository.saveMessage({
        conversationId: conv.id,
        senderId: sender.id,
        senderUsername: sender.username,
        content,
      });

      const memberIds = await chatRepository.getMemberIds(conv.id);
      await safePublish(memberIds, { type: 'message_received', conversation: conv, message });

      return { conversation: conv, message };
    },

    async createGroup({ name, creator, members }) {
      const group = await chatRepository.createGroup({ name, creator, members });
      await safePublish(group.members.map((m) => m.id), { type: 'group_created', group });
      return group;
    },

    async addGroupMembers({ groupId, requesterId, members }) {
      await requireGroup(groupId);
      if (!(await chatRepository.isMember(groupId, requesterId))) throw forbidden();

      const updated = await chatRepository.addMembers(groupId, members);
      await safePublish(updated.members.map((m) => m.id), { type: 'user_joined', groupId, members, group: updated });
      return updated;
    },

    async removeGroupMember({ groupId, requesterId, targetUserId }) {
      const group = await requireGroup(groupId);
      const requester = group.members.find((m) => m.id === requesterId);
      if (!requester) throw forbidden();
      // Qualquer membro pode sair; remover outra pessoa exige ser admin do grupo.
      if (requesterId !== targetUserId && requester.role !== 'admin') {
        throw forbidden('Apenas administradores podem remover outros membros');
      }
      if (!group.members.some((m) => m.id === targetUserId)) throw notFound('Membro não encontrado no grupo');

      const oldMemberIds = group.members.map((m) => m.id);
      const updated = await chatRepository.removeMember(groupId, targetUserId);
      await safePublish(oldMemberIds, { type: 'user_left', groupId, userId: targetUserId, group: updated });
      return updated;
    },

    async listConversations(userId, type = null) {
      return chatRepository.listUserConversations(userId, type);
    },

    async openDirectConversation({ sender, recipient }) {
      if (!recipient || recipient.id === sender.id) {
        throw validationError([{ field: 'recipient', message: 'Não é possível abrir conversa com você mesmo' }]);
      }
      const conversation = await chatRepository.findOrCreateDirectConversation(sender, recipient);
      if (typeof chatRepository.reopenConversation === 'function') {
        await chatRepository.reopenConversation(conversation.id, sender.id);
      }
      return chatRepository.getConversationById(conversation.id);
    },

    async hideConversation({ conversationId, userId }) {
      const conv = await chatRepository.getConversationById(conversationId);
      if (!conv) throw notFound('Conversa não encontrada');
      if (!(await chatRepository.isMember(conversationId, userId))) throw forbidden();
      return chatRepository.hideConversation(conversationId, userId);
    },

    async clearConversation({ conversationId, userId }) {
      const conv = await chatRepository.getConversationById(conversationId);
      if (!conv) throw notFound('Conversa não encontrada');
      if (!(await chatRepository.isMember(conversationId, userId))) throw forbidden();
      return chatRepository.clearConversation(conversationId, userId);
    },

    async getConversationDetails(conversationId, userId) {
      const conv = await chatRepository.getConversationById(conversationId);
      if (!conv) throw notFound('Conversa não encontrada');
      if (!(await chatRepository.isMember(conversationId, userId))) throw forbidden();
      return conv;
    },

    async getHistory(conversationId, userId, query) {
      const conv = await chatRepository.getConversationById(conversationId);
      if (!conv) throw notFound('Conversa não encontrada');
      if (!(await chatRepository.isMember(conversationId, userId))) throw forbidden();
      return chatRepository.getMessages(conversationId, { ...query, userId });
    },
  };
}

module.exports = { createChatService };
