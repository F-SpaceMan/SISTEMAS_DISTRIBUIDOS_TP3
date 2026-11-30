const { randomUUID } = require('crypto');

class InMemoryChatRepository {
  constructor() {
    this.conversations = new Map();
    this.messages = [];
    this.userState = new Map(); // conversationId -> Map(userId -> {hiddenAt, clearedAt})
    this.lastTimestamp = 0;
  }

  #timestamp() {
    const now = Date.now();
    this.lastTimestamp = Math.max(now, this.lastTimestamp + 1);
    return new Date(this.lastTimestamp).toISOString();
  }

  #getState(conversationId, userId, create = false) {
    let byUser = this.userState.get(conversationId);
    if (!byUser && create) {
      byUser = new Map();
      this.userState.set(conversationId, byUser);
    }
    if (!byUser) return { hiddenAt: null, clearedAt: null };
    const state = byUser.get(userId);
    return state ? { ...state } : { hiddenAt: null, clearedAt: null };
  }

  #setState(conversationId, userId, patch) {
    const byUser = this.userState.get(conversationId) || new Map();
    const current = byUser.get(userId) || { hiddenAt: null, clearedAt: null };
    byUser.set(userId, { ...current, ...patch });
    this.userState.set(conversationId, byUser);
    return this.#getState(conversationId, userId);
  }

  async findOrCreateDirectConversation(userA, userB) {
    for (const conv of this.conversations.values()) {
      if (conv.type !== 'direct') continue;
      const ids = conv.members.map((m) => m.id);
      if (ids.includes(userA.id) && ids.includes(userB.id)) return structuredClone(conv);
    }
    const now = this.#timestamp();
    const conv = {
      id: randomUUID(),
      type: 'direct',
      name: null,
      createdAt: now,
      members: [
        { id: userA.id, username: userA.username, role: 'member', joinedAt: now },
        { id: userB.id, username: userB.username, role: 'member', joinedAt: now },
      ],
    };
    this.conversations.set(conv.id, conv);
    return structuredClone(conv);
  }

  async createGroup({ name, creator, members }) {
    const memberList = [
      { id: creator.id, username: creator.username, role: 'admin', joinedAt: this.#timestamp() },
    ];
    for (const m of members) {
      if (m.id === creator.id || memberList.some((x) => x.id === m.id)) continue;
      memberList.push({ id: m.id, username: m.username, role: 'member', joinedAt: this.#timestamp() });
    }
    const conv = {
      id: randomUUID(),
      type: 'group',
      name,
      createdAt: this.#timestamp(),
      members: memberList,
    };
    this.conversations.set(conv.id, conv);
    return structuredClone(conv);
  }

  async addMembers(conversationId, members) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    for (const m of members) {
      if (!conv.members.some((x) => x.id === m.id)) {
        conv.members.push({ id: m.id, username: m.username, role: 'member', joinedAt: this.#timestamp() });
      }
    }
    return structuredClone(conv);
  }

  async removeMember(conversationId, userId) {
    const conv = this.conversations.get(conversationId);
    if (!conv) return null;
    conv.members = conv.members.filter((m) => m.id !== userId);
    return structuredClone(conv);
  }

  async getConversationById(id) {
    const conv = this.conversations.get(id);
    return conv ? structuredClone(conv) : null;
  }

  async isMember(conversationId, userId) {
    const conv = this.conversations.get(conversationId);
    return Boolean(conv && conv.members.some((m) => m.id === userId));
  }

  async getMemberIds(conversationId) {
    const conv = this.conversations.get(conversationId);
    return conv ? conv.members.map((m) => m.id) : [];
  }

  async listUserConversations(userId, typeFilter = null) {
    return [...this.conversations.values()]
      .filter((c) => c.members.some((m) => m.id === userId) && (!typeFilter || c.type === typeFilter))
      .map((c) => {
        const state = this.#getState(c.id, userId);
        const msgs = this.messages.filter((m) => m.conversationId === c.id);
        const latest = msgs[msgs.length - 1] || null;
        if (state.hiddenAt && (!latest || new Date(latest.createdAt) < new Date(state.hiddenAt))) return null;
        const visible = state.clearedAt
          ? msgs.filter((m) => new Date(m.createdAt) > new Date(state.clearedAt))
          : msgs;
        const last = visible[visible.length - 1] || null;
        return {
          ...structuredClone(c),
          hiddenAt: state.hiddenAt,
          clearedAt: state.clearedAt,
          lastMessage: last
            ? { content: last.content, senderUsername: last.senderUsername, createdAt: last.createdAt }
            : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.lastMessage?.createdAt || b.createdAt) - new Date(a.lastMessage?.createdAt || a.createdAt));
  }

  async hideConversation(conversationId, userId) {
    return this.#setState(conversationId, userId, { hiddenAt: this.#timestamp() });
  }

  async reopenConversation(conversationId, userId) {
    const current = this.states.get(`${conversationId}:${userId}`) || { clearedAt: null };
    this.states.set(`${conversationId}:${userId}`, { hiddenAt: null, clearedAt: current.clearedAt || null });
    return this.getConversationUserState(conversationId, userId);
  }

  async clearConversation(conversationId, userId) {
    return this.#setState(conversationId, userId, { clearedAt: this.#timestamp() });
  }

  async getConversationUserState(conversationId, userId) {
    return this.#getState(conversationId, userId);
  }

  async saveMessage({ conversationId, senderId, senderUsername, content }) {
    const msg = {
      id: randomUUID(),
      conversationId,
      senderId,
      senderUsername,
      content,
      createdAt: this.#timestamp(),
    };
    this.messages.push(msg);
    return structuredClone(msg);
  }

  async getMessages(conversationId, { limit = 50, before, userId } = {}) {
    const state = userId ? this.#getState(conversationId, userId) : { clearedAt: null };
    let list = this.messages.filter((m) => m.conversationId === conversationId);
    if (state.clearedAt) list = list.filter((m) => new Date(m.createdAt) > new Date(state.clearedAt));
    if (before) list = list.filter((m) => m.createdAt < before);
    return structuredClone(list.slice(-limit));
  }
}

module.exports = { InMemoryChatRepository };
