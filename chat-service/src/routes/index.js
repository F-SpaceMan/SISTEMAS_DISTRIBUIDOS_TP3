const { Router } = require('express');
const { validate } = require('../middlewares/validate');
const {
  sendMessageSchema,
  createGroupSchema,
  addMembersSchema,
  idParamSchema,
  memberParamSchema,
  historyQuerySchema,
  userStatusParamSchema,
  directConversationSchema,
} = require('../validators/schemas');

function buildRoutes({ chatController, authenticate }) {
  const router = Router();

  router.post('/messages', authenticate, validate(sendMessageSchema), chatController.sendMessage);

  router.get('/conversations', authenticate, chatController.listConversations);
  router.post('/conversations/direct', authenticate, validate(directConversationSchema), chatController.openDirectConversation);
  router.post('/conversations/:id/clear', authenticate, validate(idParamSchema, 'params'), chatController.clearConversation);
  router.delete('/conversations/:id/me', authenticate, validate(idParamSchema, 'params'), chatController.hideConversation);
  router.get('/presence/users/:userId/status', authenticate, validate(userStatusParamSchema, 'params'), chatController.getPresenceStatus);
  router.get(
    '/conversations/:id/messages',
    authenticate,
    validate(idParamSchema, 'params'),
    validate(historyQuerySchema, 'query'),
    chatController.getHistory
  );

  router.post('/groups', authenticate, validate(createGroupSchema), chatController.createGroup);
  router.get('/groups', authenticate, chatController.listGroups);
  router.get('/groups/:id', authenticate, validate(idParamSchema, 'params'), chatController.getGroup);
  router.post(
    '/groups/:id/members',
    authenticate,
    validate(idParamSchema, 'params'),
    validate(addMembersSchema),
    chatController.addMembers
  );
  router.delete(
    '/groups/:id/members/:userId',
    authenticate,
    validate(memberParamSchema, 'params'),
    chatController.removeMember
  );

  return router;
}

module.exports = { buildRoutes };
