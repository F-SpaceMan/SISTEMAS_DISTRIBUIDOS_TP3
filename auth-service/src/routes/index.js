const express = require('express');
const { Router } = express;
const { validate } = require('../middlewares/validate');
const {
  registerSchema,
  loginSchema,
  idParamSchema,
  listQuerySchema,
  updateProfileSchema,
  deleteAccountSchema,
  avatarSchema,
} = require('../validators/schemas');

function buildRoutes({ authController, userController, authenticate }) {
  const router = Router();

  router.post('/auth/register', validate(registerSchema), authController.register);
  router.post('/auth/login', validate(loginSchema), authController.login);
  router.get('/auth/me', authenticate, authController.me);

  const avatarJson = express.json({ limit: '900kb' });
  router.patch('/users/me', authenticate, validate(updateProfileSchema), userController.updateMe);
  router.delete('/users/me', authenticate, validate(deleteAccountSchema), userController.deleteMe);
  router.put('/users/me/avatar', authenticate, avatarJson, validate(avatarSchema), userController.setAvatar);
  router.delete('/users/me/avatar', authenticate, userController.clearAvatar);
  router.get('/users/:id/avatar', validate(idParamSchema, 'params'), userController.getAvatar);

  router.get('/users', authenticate, validate(listQuerySchema, 'query'), userController.list);
  router.get('/users/:id', authenticate, validate(idParamSchema, 'params'), userController.getById);

  return router;
}

module.exports = { buildRoutes };
