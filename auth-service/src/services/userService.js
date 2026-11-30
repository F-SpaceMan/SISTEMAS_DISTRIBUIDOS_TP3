const { notFound, unauthorized, usernameTaken, emailTaken } = require('../utils/errors');
const { toPublicUser, toPrivateUser } = require('../models/user');

function createUserService({ userRepository, passwordService, tokenService, avatarStorage, userLifecycle, logger = console }) {
  return {
    async getPublicById(id) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      return toPublicUser(user);
    },

    async getProfile(id) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      return toPrivateUser(user);
    },

    async list({ limit, offset, q }) {
      const { items, total } = await userRepository.list({ limit, offset, q });
      return { users: items.map(toPublicUser), pagination: { limit, offset, total } };
    },

    async updateMe({ id, username, email, currentPassword, newPassword }) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      if (!(await passwordService.verify(currentPassword, user.passwordHash))) {
        throw unauthorized('INVALID_CURRENT_PASSWORD', 'Senha atual incorreta');
      }
      if (username !== undefined && username.toLowerCase() !== user.username.toLowerCase()) {
        const existing = await userRepository.findByUsername(username);
        if (existing && existing.id !== id) throw usernameTaken();
      }
      if (email !== undefined && email.toLowerCase() !== user.email.toLowerCase()) {
        const existing = await userRepository.findByEmail(email);
        if (existing && existing.id !== id) throw emailTaken();
      }

      const passwordHash = newPassword ? await passwordService.hash(newPassword) : undefined;
      const updated = await userRepository.updateProfile(id, { username, email, passwordHash });
      if (!updated) throw notFound('Usuário não encontrado');
      const publicUser = toPrivateUser(updated);
      if (userLifecycle) {
        try { await userLifecycle.publishUpdated(id, { id, username: updated.username }); }
        catch (err) { logger.error('[user-lifecycle] falha ao publicar atualização:', err.message); }
      }
      return {
        user: publicUser,
        token: tokenService.sign(updated),
        tokenType: 'Bearer',
        expiresIn: tokenService.expiresInSeconds,
      };
    },

    async setAvatar({ id, dataUrl }) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      const avatar = await avatarStorage.saveDataUrl(dataUrl, id);
      try {
        const updated = await userRepository.setAvatar(id, avatar);
        if (!updated) throw notFound('Usuário não encontrado');
        if (user.avatarFilename) await avatarStorage.remove(user.avatarFilename);
        if (userLifecycle) {
          try { await userLifecycle.publishUpdated(id, { id, username: updated.username, avatarUrl: toPrivateUser(updated).avatarUrl, avatarUpdatedAt: toPrivateUser(updated).avatarUpdatedAt }); }
          catch (err) { logger.error('[user-lifecycle] falha ao publicar atualização de avatar:', err.message); }
        }
        return toPrivateUser(updated);
      } catch (err) {
        await avatarStorage.remove(avatar.filename).catch((cleanupErr) => logger.error('[avatar] falha ao limpar arquivo novo:', cleanupErr.message));
        throw err;
      }
    },

    async clearAvatar(id) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      const updated = await userRepository.clearAvatar(id);
      if (user.avatarFilename) await avatarStorage.remove(user.avatarFilename);
      if (userLifecycle) {
        try { await userLifecycle.publishUpdated(id, { id, username: updated.username, avatarUrl: toPrivateUser(updated).avatarUrl, avatarUpdatedAt: toPrivateUser(updated).avatarUpdatedAt }); }
        catch (err) { logger.error('[user-lifecycle] falha ao publicar atualização de avatar:', err.message); }
      }
      return toPrivateUser(updated);
    },

    async streamAvatar(id, res) {
      const user = await userRepository.findById(id);
      if (!user?.avatarFilename) throw notFound('Foto de perfil não encontrada');
      const filepath = avatarStorage.pathFor(user.avatarFilename);
      if (!filepath) throw notFound('Foto de perfil não encontrada');
      res.setHeader('Content-Type', user.avatarMime || 'application/octet-stream');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.sendFile(filepath);
    },

    async deleteMe({ id, currentPassword }) {
      const user = await userRepository.findById(id);
      if (!user) throw notFound('Usuário não encontrado');
      if (!(await passwordService.verify(currentPassword, user.passwordHash))) {
        throw unauthorized('INVALID_CURRENT_PASSWORD', 'Senha atual incorreta');
      }

      // Marca primeiro no Redis: o chat-service rejeita imediatamente tokens antigos.
      if (userLifecycle) await userLifecycle.markDeleted(id);
      try {
        const deleted = await userRepository.deleteById(id);
        if (!deleted) throw notFound('Usuário não encontrado');
        if (deleted.avatarFilename) await avatarStorage.remove(deleted.avatarFilename);
        if (userLifecycle) {
          try { await userLifecycle.publishDeleted(id); }
          catch (err) { logger.error('[user-lifecycle] falha ao publicar exclusão:', err.message); }
        }
        return { deleted: true };
      } catch (err) {
        if (userLifecycle) await userLifecycle.unmarkDeleted(id).catch(() => {});
        throw err;
      }
    },
  };
}

module.exports = { createUserService };
