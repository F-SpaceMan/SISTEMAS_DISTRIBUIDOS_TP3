// Um ROLLBACK que falha (conexão caída) não pode mascarar o erro original.
async function safeRollback(client) {
  try {
    await client.query('ROLLBACK');
  } catch {
    /* mantém o erro original */
  }
}

class PgChatRepository {
  constructor(pool, instanceId = null) {
    this.pool = pool;
    this.instanceId = instanceId;
  }

  async findOrCreateDirectConversation(userA, userB) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const pairKey = [userA.id, userB.id].sort().join(':');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [pairKey]);
      const existing = await client.query(
        `SELECT c.id, c.type, c.name, c.created_at
         FROM conversations c
         JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = $1
         JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = $2
         WHERE c.type = 'direct'
         LIMIT 1`,
        [userA.id, userB.id]
      );

      if (existing.rows[0]) {
        await client.query('COMMIT');
        return this.#hydrateConversation(existing.rows[0]);
      }

      const created = await client.query(
        `INSERT INTO conversations (type, created_by) VALUES ('direct', $1) RETURNING id, type, name, created_at`,
        [userA.id]
      );
      const conv = created.rows[0];

      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id, username, role)
         VALUES ($1, $2, $3, 'member'), ($1, $4, $5, 'member')
         ON CONFLICT DO NOTHING`,
        [conv.id, userA.id, userA.username, userB.id, userB.username]
      );

      await client.query('COMMIT');
      return this.#hydrateConversation(conv);
    } catch (err) {
      await safeRollback(client);
      throw err;
    } finally {
      client.release();
    }
  }

  async createGroup({ name, creator, members }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO conversations (type, name, created_by)
         VALUES ('group', $1, $2) RETURNING id, type, name, created_at`,
        [name, creator.id]
      );
      const group = rows[0];

      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id, username, role)
         VALUES ($1, $2, $3, 'admin')`,
        [group.id, creator.id, creator.username]
      );

      for (const m of members) {
        if (m.id === creator.id) continue;
        await client.query(
          `INSERT INTO conversation_members (conversation_id, user_id, username, role)
           VALUES ($1, $2, $3, 'member') ON CONFLICT DO NOTHING`,
          [group.id, m.id, m.username]
        );
      }

      await client.query('COMMIT');
      return this.#hydrateConversation(group);
    } catch (err) {
      await safeRollback(client);
      throw err;
    } finally {
      client.release();
    }
  }

  async addMembers(conversationId, members) {
    for (const m of members) {
      await this.pool.query(
        `INSERT INTO conversation_members (conversation_id, user_id, username, role)
         VALUES ($1, $2, $3, 'member') ON CONFLICT DO NOTHING`,
        [conversationId, m.id, m.username]
      );
    }
    return this.getConversationById(conversationId);
  }

  async removeMember(conversationId, userId) {
    await this.pool.query(
      `DELETE FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    return this.getConversationById(conversationId);
  }

  async getConversationById(id) {
    const { rows } = await this.pool.query(
      `SELECT id, type, name, created_by, created_at FROM conversations WHERE id = $1`,
      [id]
    );
    if (!rows[0]) return null;
    return this.#hydrateConversation(rows[0]);
  }

  async isMember(conversationId, userId) {
    const { rows } = await this.pool.query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    return rows.length > 0;
  }

  async updateUserSnapshot(userId, username) {
    await this.pool.query(
      `UPDATE conversation_members SET username = $1 WHERE user_id = $2`,
      [username, userId]
    );
    await this.pool.query(
      `UPDATE messages SET sender_username = $1 WHERE sender_id = $2`,
      [username, userId]
    );
  }

  async deleteUserData(userId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Conversas privadas desaparecem quando um dos dois titulares encerra a conta.
      await client.query(
        `DELETE FROM conversations c
         USING conversation_members cm
         WHERE c.id = cm.conversation_id
           AND cm.user_id = $1
           AND c.type = 'direct'`,
        [userId]
      );

      // Em grupos, preservamos o histórico para os demais e anonimamos mensagens antigas.
      await client.query(
        `UPDATE messages
         SET sender_username = 'Usuário removido'
         WHERE sender_id = $1`,
        [userId]
      );
      await client.query('UPDATE conversations SET created_by = NULL WHERE created_by = $1', [userId]);

      // Antes de remover o membro administrador, promove o membro mais antigo restante.
      const { rows: adminGroups } = await client.query(
        `SELECT cm.conversation_id
         FROM conversation_members cm
         JOIN conversations c ON c.id = cm.conversation_id
         WHERE cm.user_id = $1 AND cm.role = 'admin' AND c.type = 'group'`,
        [userId]
      );
      for (const row of adminGroups) {
        await client.query(
          `UPDATE conversation_members
           SET role = 'admin'
           WHERE conversation_id = $1
             AND user_id = (
               SELECT user_id FROM conversation_members
               WHERE conversation_id = $1 AND user_id <> $2
               ORDER BY joined_at ASC, user_id
               LIMIT 1
             )`,
          [row.conversation_id, userId]
        );
      }

      await client.query('DELETE FROM conversation_user_state WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM conversation_members WHERE user_id = $1', [userId]);
      // Grupos que ficaram vazios não representam mais uma conversa acessível.
      await client.query(
        `DELETE FROM conversations c
         WHERE NOT EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = c.id)`,
      );

      await client.query('COMMIT');
    } catch (err) {
      await safeRollback(client);
      throw err;
    } finally {
      client.release();
    }
  }

  async getMemberIds(conversationId) {
    const { rows } = await this.pool.query(
      `SELECT user_id FROM conversation_members WHERE conversation_id = $1`,
      [conversationId]
    );
    return rows.map((r) => r.user_id);
  }

  async listUserConversations(userId, typeFilter = null) {
    const params = [userId];
    let typeClause = '';
    if (typeFilter) {
      params.push(typeFilter);
      typeClause = `AND c.type = $2`;
    }

    const { rows } = await this.pool.query(
      `SELECT c.id, c.type, c.name, c.created_at,
              cus.hidden_at, cus.cleared_at,
              anymsg.created_at AS latest_message_at,
              lm.content AS last_message_content,
              lm.sender_username AS last_message_sender,
              lm.created_at AS last_message_at
       FROM conversations c
       JOIN conversation_members cm
         ON cm.conversation_id = c.id AND cm.user_id = $1
       LEFT JOIN conversation_user_state cus
         ON cus.conversation_id = c.id AND cus.user_id = $1
       LEFT JOIN LATERAL (
         SELECT created_at
         FROM messages m
         WHERE m.conversation_id = c.id
         ORDER BY m.created_at DESC
         LIMIT 1
       ) anymsg ON true
       LEFT JOIN LATERAL (
         SELECT content, sender_username, created_at
         FROM messages m
         WHERE m.conversation_id = c.id
           AND (cus.cleared_at IS NULL OR m.created_at > cus.cleared_at)
         ORDER BY m.created_at DESC
         LIMIT 1
       ) lm ON true
       WHERE 1=1
         ${typeClause}
         AND (cus.hidden_at IS NULL OR anymsg.created_at >= cus.hidden_at)
       ORDER BY COALESCE(lm.created_at, c.created_at) DESC`,
      params
    );

    const membersByConv = await this.#fetchMembers(rows.map((r) => r.id));
    return rows.map((r) => ({
      ...this.#toConversation(r, membersByConv.get(r.id) || []),
      hiddenAt: r.hidden_at || null,
      clearedAt: r.cleared_at || null,
      lastMessage: r.last_message_content
        ? {
            content: r.last_message_content,
            senderUsername: r.last_message_sender,
            createdAt: r.last_message_at,
          }
        : null,
    }));
  }

  async hideConversation(conversationId, userId) {
    await this.pool.query(
      `INSERT INTO conversation_user_state (conversation_id, user_id, hidden_at)
       VALUES ($1, $2, clock_timestamp())
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET hidden_at = EXCLUDED.hidden_at`,
      [conversationId, userId]
    );
    return this.getConversationUserState(conversationId, userId);
  }

  async reopenConversation(conversationId, userId) {
    await this.pool.query(
      `INSERT INTO conversation_user_state (conversation_id, user_id, hidden_at)
       VALUES ($1, $2, NULL)
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET hidden_at = NULL`,
      [conversationId, userId]
    );
    return this.getConversationUserState(conversationId, userId);
  }

  async clearConversation(conversationId, userId) {
    await this.pool.query(
      `INSERT INTO conversation_user_state (conversation_id, user_id, cleared_at)
       VALUES ($1, $2, clock_timestamp())
       ON CONFLICT (conversation_id, user_id)
       DO UPDATE SET cleared_at = EXCLUDED.cleared_at`,
      [conversationId, userId]
    );
    return this.getConversationUserState(conversationId, userId);
  }

  async getConversationUserState(conversationId, userId) {
    const { rows } = await this.pool.query(
      `SELECT hidden_at, cleared_at
       FROM conversation_user_state
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    return rows[0]
      ? { hiddenAt: rows[0].hidden_at || null, clearedAt: rows[0].cleared_at || null }
      : { hiddenAt: null, clearedAt: null };
  }

  async saveMessage({ conversationId, senderId, senderUsername, content }) {
    const { rows } = await this.pool.query(
      `INSERT INTO messages (conversation_id, sender_id, sender_username, content, instance_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, conversation_id, sender_id, sender_username, content, created_at`,
      [conversationId, senderId, senderUsername, content, this.instanceId]
    );
    const m = rows[0];
    return {
      id: m.id,
      conversationId: m.conversation_id,
      senderId: m.sender_id,
      senderUsername: m.sender_username,
      content: m.content,
      createdAt: m.created_at,
    };
  }

  async getMessages(conversationId, { limit = 50, before, userId } = {}) {
    const params = [conversationId, limit];
    const beforeClause = before ? `AND m.created_at < $3` : '';
    if (before) params.push(before);
    let clearClause = '';
    if (userId) {
      params.push(userId);
      clearClause = `
        AND (cus.cleared_at IS NULL OR m.created_at > cus.cleared_at)
      `;
    }

    const { rows } = await this.pool.query(
      `SELECT m.id, m.conversation_id, m.sender_id, m.sender_username, m.content, m.created_at
       FROM messages m
       ${userId ? `LEFT JOIN conversation_user_state cus ON cus.conversation_id = m.conversation_id AND cus.user_id = $${params.length}` : ''}
       WHERE m.conversation_id = $1 ${beforeClause} ${clearClause}
       ORDER BY m.created_at DESC
       LIMIT $2`,
      params
    );

    return rows.reverse().map((m) => ({
      id: m.id,
      conversationId: m.conversation_id,
      senderId: m.sender_id,
      senderUsername: m.sender_username,
      content: m.content,
      createdAt: m.created_at,
    }));
  }

  async #fetchMembers(conversationIds) {
    const byConv = new Map();
    if (conversationIds.length === 0) return byConv;
    const { rows } = await this.pool.query(
      `SELECT conversation_id, user_id, username, role, joined_at
       FROM conversation_members
       WHERE conversation_id = ANY($1::uuid[])
       ORDER BY joined_at ASC`,
      [conversationIds]
    );
    for (const m of rows) {
      if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []);
      byConv.get(m.conversation_id).push(m);
    }
    return byConv;
  }

  #toConversation(row, members) {
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      createdAt: row.created_at,
      members: members.map((m) => ({
        id: m.user_id,
        username: m.username,
        role: m.role,
        joinedAt: m.joined_at,
      })),
    };
  }

  async #hydrateConversation(row) {
    const { rows: members } = await this.pool.query(
      `SELECT user_id, username, role, joined_at
       FROM conversation_members
       WHERE conversation_id = $1
       ORDER BY joined_at ASC`,
      [row.id]
    );
    return this.#toConversation(row, members);
  }
}

module.exports = { PgChatRepository };
