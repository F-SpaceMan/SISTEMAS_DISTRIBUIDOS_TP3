const { randomUUID } = require('crypto');
const { usernameTaken, emailTaken } = require('../utils/errors');

class InMemoryUserRepository {
  constructor() {
    this.users = new Map();
  }

  async create({ username, email, passwordHash }) {
    const all = [...this.users.values()];
    if (all.some((u) => u.username.toLowerCase() === username.toLowerCase())) throw usernameTaken();
    if (all.some((u) => u.email.toLowerCase() === email.toLowerCase())) throw emailTaken();
    const now = new Date();
    const user = { id: randomUUID(), username, email, passwordHash, createdAt: now, updatedAt: now, avatarFilename: null, avatarMime: null, avatarSize: null, avatarUpdatedAt: now };
    this.users.set(user.id, user);
    return { ...user };
  }

  async findById(id) { const u = this.users.get(id); return u ? { ...u } : null; }
  async findByUsername(username) { const u = [...this.users.values()].find((x) => x.username.toLowerCase() === username.toLowerCase()); return u ? { ...u } : null; }
  async findByEmail(email) { const u = [...this.users.values()].find((x) => x.email.toLowerCase() === email.toLowerCase()); return u ? { ...u } : null; }
  async findByLogin(login) { return (await this.findByUsername(login)) || (await this.findByEmail(login)); }

  async list({ limit, offset, q }) {
    const prefix = (q || '').toLowerCase();
    const filtered = [...this.users.values()]
      .filter((u) => u.username.toLowerCase().startsWith(prefix))
      .sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
    return { items: filtered.slice(offset, offset + limit).map((u) => ({ ...u })), total: filtered.length };
  }

  async updateProfile(id, { username, email, passwordHash }) {
    const current = this.users.get(id);
    if (!current) return null;
    if (username !== undefined && [...this.users.values()].some((u) => u.id !== id && u.username.toLowerCase() === username.toLowerCase())) throw usernameTaken();
    if (email !== undefined && [...this.users.values()].some((u) => u.id !== id && u.email.toLowerCase() === email.toLowerCase())) throw emailTaken();
    const updated = { ...current, ...(username !== undefined ? { username } : {}), ...(email !== undefined ? { email } : {}), ...(passwordHash !== undefined ? { passwordHash } : {}), updatedAt: new Date() };
    this.users.set(id, updated);
    return { ...updated };
  }

  async setAvatar(id, avatar) {
    const current = this.users.get(id);
    if (!current) return null;
    const updated = { ...current, avatarFilename: avatar.filename, avatarMime: avatar.mimeType, avatarSize: avatar.size, avatarUpdatedAt: new Date(), updatedAt: new Date() };
    this.users.set(id, updated);
    return { ...updated };
  }

  async clearAvatar(id) {
    const current = this.users.get(id);
    if (!current) return null;
    const updated = { ...current, avatarFilename: null, avatarMime: null, avatarSize: null, avatarUpdatedAt: new Date(), updatedAt: new Date() };
    this.users.set(id, updated);
    return { ...updated };
  }

  async deleteById(id) {
    const current = this.users.get(id);
    if (!current) return null;
    this.users.delete(id);
    return { ...current };
  }
}

module.exports = { InMemoryUserRepository };
