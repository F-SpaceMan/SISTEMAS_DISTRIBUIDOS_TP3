const { z } = require('zod');

const username = z
  .string({ required_error: 'username é obrigatório' })
  .trim()
  .min(3, 'username deve ter ao menos 3 caracteres')
  .max(30, 'username deve ter no máximo 30 caracteres')
  .regex(/^[A-Za-z0-9_.-]+$/, 'username só pode conter letras, números, ponto, hífen e underscore');

const email = z
  .string({ required_error: 'email é obrigatório' })
  .trim()
  .toLowerCase()
  .max(254, 'email muito longo')
  .email('email inválido');

const password = z
  .string({ required_error: 'password é obrigatório' })
  .min(8, 'password deve ter ao menos 8 caracteres')
  .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'password deve ter no máximo 72 bytes')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'password deve conter ao menos uma letra e um número');

const registerSchema = z.object({ username, email, password });
const loginSchema = z.object({
  login: z.string({ required_error: 'login é obrigatório' }).trim().min(1, 'login é obrigatório').max(254),
  password: z.string({ required_error: 'password é obrigatório' }).min(1, 'password é obrigatório').max(128),
});
const idParamSchema = z.object({ id: z.string().uuid('id inválido') });
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(30).optional(),
});

const updateProfileSchema = z.object({
  username: username.optional(),
  email: email.optional(),
  currentPassword: password,
  newPassword: password.optional(),
}).superRefine((value, ctx) => {
  if (value.newPassword && value.newPassword === value.currentPassword) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['newPassword'], message: 'A nova senha deve ser diferente da atual' });
  }
  if (value.username === undefined && value.email === undefined && value.newPassword === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message: 'Informe ao menos uma alteração' });
  }
});

const deleteAccountSchema = z.object({ currentPassword: password });
const avatarSchema = z.object({ dataUrl: z.string().min(32).max(900_000) });

module.exports = {
  registerSchema,
  loginSchema,
  idParamSchema,
  listQuerySchema,
  updateProfileSchema,
  deleteAccountSchema,
  avatarSchema,
};
