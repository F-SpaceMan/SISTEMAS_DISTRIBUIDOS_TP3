const { z } = require('zod');

const userRefSchema = z.object({
  id: z.string().uuid('id de usuário inválido'),
  username: z.string().min(1).max(30),
});

const sendMessageSchema = z.object({
  conversationId: z.string().uuid().optional(),
  recipient: userRefSchema.optional(),
  recipients: z.array(userRefSchema).min(1).max(50).optional(),
  content: z.string().trim().min(1, 'Mensagem vazia').max(4000, 'Mensagem muito longa'),
}).refine(
  (d) => Boolean(d.conversationId || d.recipient || (d.recipients && d.recipients.length > 0)),
  { message: 'Informe conversationId, recipient ou recipients' }
);

const createGroupSchema = z.object({
  name: z.string().trim().min(2, 'Nome muito curto').max(80, 'Nome muito longo'),
  members: z.array(userRefSchema).default([]),
});

const addMembersSchema = z.object({
  members: z.array(userRefSchema).min(1, 'Informe ao menos um membro'),
});

const idParamSchema = z.object({ id: z.string().uuid('ID inválido') });
const userStatusParamSchema = z.object({ userId: z.string().uuid('ID de usuário inválido') });
const directConversationSchema = z.object({ recipient: userRefSchema });

const memberParamSchema = z.object({
  id: z.string().uuid('ID do grupo inválido'),
  userId: z.string().uuid('ID do usuário inválido'),
});

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.string().datetime().optional(),
});

module.exports = {
  sendMessageSchema,
  createGroupSchema,
  addMembersSchema,
  idParamSchema,
  memberParamSchema,
  historyQuerySchema,
  userStatusParamSchema,
  directConversationSchema,
};
