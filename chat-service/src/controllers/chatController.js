function createChatController({ chatService, presence }) {
  return {
    sendMessage: async (req, res, next) => {
      try {
        const result = await chatService.sendMessage({ sender: req.user, ...req.body });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },

    listConversations: async (req, res, next) => {
      try {
        const conversations = await chatService.listConversations(req.user.id);
        res.json({ conversations });
      } catch (err) {
        next(err);
      }
    },

    openDirectConversation: async (req, res, next) => {
      try {
        const conversation = await chatService.openDirectConversation({ sender: req.user, recipient: req.body.recipient });
        res.status(200).json({ conversation });
      } catch (err) {
        next(err);
      }
    },

    hideConversation: async (req, res, next) => {
      try {
        const state = await chatService.hideConversation({ conversationId: req.params.id, userId: req.user.id });
        res.json({ state });
      } catch (err) {
        next(err);
      }
    },

    clearConversation: async (req, res, next) => {
      try {
        const state = await chatService.clearConversation({ conversationId: req.params.id, userId: req.user.id });
        res.json({ state });
      } catch (err) {
        next(err);
      }
    },

    getPresenceStatus: async (req, res, next) => {
      try {
        const status = await presence.getStatus(req.params.userId);
        res.json({ status });
      } catch (err) {
        next(err);
      }
    },

    getHistory: async (req, res, next) => {
      try {
        const messages = await chatService.getHistory(req.params.id, req.user.id, req.query);
        res.json({ messages });
      } catch (err) {
        next(err);
      }
    },

    createGroup: async (req, res, next) => {
      try {
        const group = await chatService.createGroup({
          name: req.body.name,
          creator: req.user,
          members: req.body.members,
        });
        res.status(201).json({ group });
      } catch (err) {
        next(err);
      }
    },

    listGroups: async (req, res, next) => {
      try {
        const groups = await chatService.listConversations(req.user.id, 'group');
        res.json({ groups });
      } catch (err) {
        next(err);
      }
    },

    getGroup: async (req, res, next) => {
      try {
        const group = await chatService.getConversationDetails(req.params.id, req.user.id);
        res.json({ group });
      } catch (err) {
        next(err);
      }
    },

    addMembers: async (req, res, next) => {
      try {
        const group = await chatService.addGroupMembers({
          groupId: req.params.id,
          requesterId: req.user.id,
          members: req.body.members,
        });
        res.json({ group });
      } catch (err) {
        next(err);
      }
    },

    removeMember: async (req, res, next) => {
      try {
        const group = await chatService.removeGroupMember({
          groupId: req.params.id,
          requesterId: req.user.id,
          targetUserId: req.params.userId,
        });
        res.json({ group });
      } catch (err) {
        next(err);
      }
    },
  };
}

module.exports = { createChatController };
