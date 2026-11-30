const { usernameTaken, emailTaken } = require('../utils/errors');

const COLUMNS = 'id, username, email, password_hash, created_at, updated_at, avatar_filename, avatar_mime, avatar_size';

const mapRow = (r) =>
  r && {
    id: r.id,
    username: r.username,
    email: r.email,
    passwordHash: r.password_hash,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    avatarFilename: r.avatar_filename || null,
    avatarMime: r.avatar_mime || null,
    avatarSize: r.avatar_size || null,
    avatarUpdatedAt: r.updated_at,
  };

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

class PgUserRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async create({ username, email, passwordHash }) {
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO users (username, email, password_hash)
         VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
        [username, email, passwordHash]
      );
      return mapRow(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        throw String(err.constraint || '').includes('email') ? emailTaken() : usernameTaken();
      }
      throw err;
    }
  }

  async findById(id) {
    const { rows } = await this.pool.query(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
    return mapRow(rows[0]) || null;
  }

  async findByUsername(username) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM users WHERE LOWER(username) = LOWER($1)`,
      [username]
    );
    return mapRow(rows[0]) || null;
  }

  async findByEmail(email) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM users WHERE LOWER(email) = LOWER($1)`,
      [email]
    );
    return mapRow(rows[0]) || null;
  }

  async findByLogin(login) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM users
       WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1) LIMIT 1`,
      [login]
    );
    return mapRow(rows[0]) || null;
  }

  async list({ limit, offset, q }) {
    const pattern = q ? `${escapeLike(q.toLowerCase())}%` : '%';
    const [items, total] = await Promise.all([
      this.pool.query(
        `SELECT ${COLUMNS} FROM users
         WHERE LOWER(username) LIKE $1
         ORDER BY LOWER(username), id LIMIT $2 OFFSET $3`,
        [pattern, limit, offset]
      ),
      this.pool.query(`SELECT COUNT(*)::int AS total FROM users WHERE LOWER(username) LIKE $1`, [pattern]),
    ]);
    return { items: items.rows.map(mapRow), total: total.rows[0].total };
  }

  async updateProfile(id, { username, email, passwordHash }) {
    const fields = [];
    const values = [];
    if (username !== undefined) { values.push(username); fields.push(`username = $${values.length}`); }
    if (email !== undefined) { values.push(email); fields.push(`email = $${values.length}`); }
    if (passwordHash !== undefined) { values.push(passwordHash); fields.push(`password_hash = $${values.length}`); }
    if (fields.length === 0) return this.findById(id);
    fields.push('updated_at = now()');
    values.push(id);
    try {
      const { rows } = await this.pool.query(
        `UPDATE users SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING ${COLUMNS}`,
        values
      );
      return mapRow(rows[0]) || null;
    } catch (err) {
      if (err.code === '23505') {
        throw String(err.constraint || '').includes('email') ? emailTaken() : usernameTaken();
      }
      throw err;
    }
  }

  async setAvatar(id, { filename, mimeType, size }) {
    const { rows } = await this.pool.query(
      `UPDATE users
       SET avatar_filename = $1, avatar_mime = $2, avatar_size = $3, updated_at = now()
       WHERE id = $4 RETURNING ${COLUMNS}`,
      [filename, mimeType, size, id]
    );
    return mapRow(rows[0]) || null;
  }

  async clearAvatar(id) {
    const { rows } = await this.pool.query(
      `UPDATE users
       SET avatar_filename = NULL, avatar_mime = NULL, avatar_size = NULL, updated_at = now()
       WHERE id = $1 RETURNING ${COLUMNS}`,
      [id]
    );
    return mapRow(rows[0]) || null;
  }

  async deleteById(id) {
    const { rows } = await this.pool.query(`DELETE FROM users WHERE id = $1 RETURNING ${COLUMNS}`, [id]);
    return mapRow(rows[0]) || null;
  }
}

module.exports = { PgUserRepository };
