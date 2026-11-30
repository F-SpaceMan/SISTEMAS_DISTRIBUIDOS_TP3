const { PgChatRepository } = require('../../src/repositories/chatRepository');

const CONV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const alice = { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
const bob = { id: '22222222-2222-4222-8222-222222222222', username: 'bob' };
const carol = { id: '33333333-3333-4333-8333-333333333333', username: 'carol' };
const T0 = new Date('2026-01-01T10:00:00Z');

const memberRows = [
  { user_id: alice.id, username: 'alice', role: 'admin', joined_at: T0 },
  { user_id: bob.id, username: 'bob', role: 'member', joined_at: T0 },
];

/**
 * Pool simulado: responde por padrão de SQL e registra todas as chamadas.
 * `handlers` é uma lista de [regex, resposta|função]; o 1º que casar vence.
 * Consultas sem handler devolvem { rows: [] } (BEGIN/COMMIT/ROLLBACK, por exemplo).
 */
function makePool(handlers = []) {
  const calls = [];
  const run = async (sql, params) => {
    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    for (const [re, res] of handlers) {
      if (re.test(sql)) {
        const out = typeof res === 'function' ? res(sql, params) : res;
        if (out instanceof Error) throw out;
        return out;
      }
    }
    return { rows: [] };
  };
  const client = { query: jest.fn(run), release: jest.fn() };
  const pool = { query: jest.fn(run), connect: jest.fn(async () => client) };
  const sqls = () => calls.map((c) => c.sql);
  return { pool, client, calls, sqls };
}

const HYDRATE = [/FROM conversation_members\s+WHERE conversation_id/, { rows: memberRows }];

describe('PgChatRepository — persistência de mensagens', () => {
  const saved = {
    id: 'mmmmmmmm-mmmm-4mmm-8mmm-mmmmmmmmmmmm',
    conversation_id: CONV,
    sender_id: alice.id,
    sender_username: 'alice',
    content: 'Olá, Bob!',
    created_at: T0,
  };

  test('saveMessage grava com parâmetros (sem concatenar SQL), registra a réplica e mapeia snake_case → camelCase', async () => {
    const { pool, calls } = makePool([[/INSERT INTO messages/, { rows: [saved] }]]);
    const repo = new PgChatRepository(pool, 'chat-2');

    const msg = await repo.saveMessage({
      conversationId: CONV, senderId: alice.id, senderUsername: 'alice', content: 'Olá, Bob!',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/INSERT INTO messages \(conversation_id, sender_id, sender_username, content, instance_id\)/);
    expect(calls[0].params).toEqual([CONV, alice.id, 'alice', 'Olá, Bob!', 'chat-2']);
    expect(calls[0].sql).not.toContain('Olá, Bob!');
    expect(msg).toEqual({
      id: saved.id, conversationId: CONV, senderId: alice.id, senderUsername: 'alice', content: 'Olá, Bob!', createdAt: T0,
    });
  });

  test('saveMessage sem instanceId grava NULL', async () => {
    const { pool, calls } = makePool([[/INSERT INTO messages/, { rows: [saved] }]]);
    await new PgChatRepository(pool).saveMessage({ conversationId: CONV, senderId: alice.id, senderUsername: 'alice', content: 'x' });
    expect(calls[0].params[4]).toBeNull();
  });

  test('saveMessage propaga erro do banco (a mensagem não é dada como persistida)', async () => {
    const boom = new Error('conexão perdida');
    const { pool } = makePool([[/INSERT INTO messages/, boom]]);
    await expect(
      new PgChatRepository(pool).saveMessage({ conversationId: CONV, senderId: alice.id, senderUsername: 'alice', content: 'x' })
    ).rejects.toBe(boom);
  });

  test('getMessages devolve em ordem cronológica (consulta é DESC; resultado é invertido)', async () => {
    const newer = { ...saved, id: 'n', content: 'segunda', created_at: new Date('2026-01-01T10:05:00Z') };
    const older = { ...saved, id: 'o', content: 'primeira', created_at: T0 };
    const { pool, calls } = makePool([[/FROM messages/, { rows: [newer, older] }]]); // DESC, como o banco devolve
    const list = await new PgChatRepository(pool).getMessages(CONV, { limit: 2 });

    expect(list.map((m) => m.content)).toEqual(['primeira', 'segunda']);
    expect(calls[0].sql).toMatch(/ORDER BY created_at DESC LIMIT \$2/);
    expect(calls[0].params).toEqual([CONV, 2]);
  });

  test('getMessages usa limite 50 por padrão e só filtra por data quando recebe "before"', async () => {
    const a = makePool([[/FROM messages/, { rows: [] }]]);
    await new PgChatRepository(a.pool).getMessages(CONV);
    expect(a.calls[0].params).toEqual([CONV, 50]);
    expect(a.calls[0].sql).not.toMatch(/created_at < /);

    const before = '2026-01-01T10:05:00.000Z';
    const b = makePool([[/FROM messages/, { rows: [] }]]);
    await new PgChatRepository(b.pool).getMessages(CONV, { limit: 10, before });
    expect(b.calls[0].sql).toMatch(/AND created_at < \$3/);
    expect(b.calls[0].params).toEqual([CONV, 10, before]);
  });
});

describe('PgChatRepository — conversas 1:1 (transação)', () => {
  test('reutiliza a conversa existente (sem INSERT) e confirma a transação', async () => {
    const { pool, client, sqls } = makePool([
      [/FROM conversations c\s+JOIN/, { rows: [{ id: CONV, type: 'direct', name: null, created_at: T0 }] }],
      HYDRATE,
    ]);
    const conv = await new PgChatRepository(pool).findOrCreateDirectConversation(alice, bob);

    expect(conv.id).toBe(CONV);
    expect(conv.members.map((m) => m.username)).toEqual(['alice', 'bob']);
    const clientSql = client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(clientSql[0]).toBe('BEGIN');
    expect(clientSql.some((s) => /INSERT/.test(s))).toBe(false);
    expect(clientSql.at(-1)).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(sqls().length).toBeGreaterThan(0);
  });

  test('cria conversa + 2 membros quando não existe, na mesma transação', async () => {
    const { pool, client } = makePool([
      [/INSERT INTO conversations/, { rows: [{ id: CONV, type: 'direct', name: null, created_at: T0 }] }],
      HYDRATE,
    ]);
    await new PgChatRepository(pool).findOrCreateDirectConversation(alice, bob);

    const calls = client.query.mock.calls.map((c) => [c[0].replace(/\s+/g, ' ').trim(), c[1]]);
    expect(calls[0][0]).toBe('BEGIN');
    expect(calls[1][0]).toMatch(/pg_advisory_xact_lock/); // lock do par antes do SELECT/INSERT
    expect(calls[3][0]).toMatch(/INSERT INTO conversations \(type, created_by\) VALUES \('direct', \$1\)/);
    expect(calls[3][1]).toEqual([alice.id]);
    expect(calls[4][0]).toMatch(/INSERT INTO conversation_members/);
    expect(calls[4][1]).toEqual([CONV, alice.id, 'alice', bob.id, 'bob']);
    expect(calls.at(-1)[0]).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('falha no meio → ROLLBACK, conexão devolvida ao pool e erro propagado', async () => {
    const boom = new Error('falha ao inserir membros');
    const { pool, client } = makePool([
      [/INSERT INTO conversations/, { rows: [{ id: CONV, type: 'direct', name: null, created_at: T0 }] }],
      [/INSERT INTO conversation_members/, boom],
    ]);
    await expect(new PgChatRepository(pool).findOrCreateDirectConversation(alice, bob)).rejects.toBe(boom);

    const sqls = client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe('PgChatRepository — grupos e membros', () => {
  const groupRow = { id: CONV, type: 'group', name: 'Sistemas Distribuídos', created_at: T0 };

  test('createGroup grava o nome, torna o criador admin e ignora o criador duplicado na lista de membros', async () => {
    const { pool, client } = makePool([[/INSERT INTO conversations/, { rows: [groupRow] }], HYDRATE]);
    const group = await new PgChatRepository(pool).createGroup({
      name: 'Sistemas Distribuídos', creator: alice, members: [alice, bob, carol],
    });

    const calls = client.query.mock.calls.map((c) => [c[0].replace(/\s+/g, ' ').trim(), c[1]]);
    expect(calls[1][1]).toEqual(['Sistemas Distribuídos', alice.id]);
    const memberInserts = calls.filter(([s]) => /INSERT INTO conversation_members/.test(s));
    expect(memberInserts).toHaveLength(3); // criador (admin) + bob + carol; alice não é inserida duas vezes
    expect(memberInserts[0][0]).toMatch(/'admin'/);
    expect(memberInserts[0][1]).toEqual([CONV, alice.id, 'alice']);
    expect(memberInserts.slice(1).map(([, p]) => p[1])).toEqual([bob.id, carol.id]);
    expect(calls.at(-1)[0]).toBe('COMMIT');
    expect(group).toMatchObject({ id: CONV, type: 'group', name: 'Sistemas Distribuídos' });
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('createGroup: erro em qualquer inserção desfaz tudo (ROLLBACK)', async () => {
    const boom = new Error('violação');
    const { pool, client } = makePool([[/INSERT INTO conversations/, { rows: [groupRow] }], [/'member'/, boom]]);
    await expect(
      new PgChatRepository(pool).createGroup({ name: 'g', creator: alice, members: [bob] })
    ).rejects.toBe(boom);
    const sqls = client.query.mock.calls.map((c) => c[0].replace(/\s+/g, ' ').trim());
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('addMembers insere com ON CONFLICT DO NOTHING (idempotente) e devolve o grupo atualizado', async () => {
    const { pool, calls } = makePool([
      [/FROM conversations WHERE id/, { rows: [groupRow] }],
      HYDRATE,
    ]);
    const res = await new PgChatRepository(pool).addMembers(CONV, [bob, carol]);

    const inserts = calls.filter((c) => /INSERT INTO conversation_members/.test(c.sql));
    expect(inserts).toHaveLength(2);
    inserts.forEach((i) => expect(i.sql).toMatch(/ON CONFLICT DO NOTHING/));
    expect(res.id).toBe(CONV);
  });

  test('removeMember apaga somente o par (conversa, usuário)', async () => {
    const { pool, calls } = makePool([[/FROM conversations WHERE id/, { rows: [groupRow] }], HYDRATE]);
    await new PgChatRepository(pool).removeMember(CONV, bob.id);
    expect(calls[0].sql).toMatch(/DELETE FROM conversation_members WHERE conversation_id = \$1 AND user_id = \$2/);
    expect(calls[0].params).toEqual([CONV, bob.id]);
  });

  test('getConversationById devolve null quando não existe', async () => {
    const { pool } = makePool([[/FROM conversations WHERE id/, { rows: [] }]]);
    expect(await new PgChatRepository(pool).getConversationById(CONV)).toBeNull();
  });

  test('getConversationById hidrata os membros (id, username, papel, data de entrada)', async () => {
    const { pool } = makePool([[/FROM conversations WHERE id/, { rows: [groupRow] }], HYDRATE]);
    const conv = await new PgChatRepository(pool).getConversationById(CONV);
    expect(conv.members).toEqual([
      { id: alice.id, username: 'alice', role: 'admin', joinedAt: T0 },
      { id: bob.id, username: 'bob', role: 'member', joinedAt: T0 },
    ]);
  });
});

describe('PgChatRepository — autorização e listagem', () => {
  test('isMember → true/false conforme a existência da linha', async () => {
    const yes = makePool([[/SELECT 1 FROM conversation_members/, { rows: [{ '?column?': 1 }] }]]);
    const no = makePool([[/SELECT 1 FROM conversation_members/, { rows: [] }]]);
    expect(await new PgChatRepository(yes.pool).isMember(CONV, alice.id)).toBe(true);
    expect(await new PgChatRepository(no.pool).isMember(CONV, carol.id)).toBe(false);
    expect(yes.calls[0].params).toEqual([CONV, alice.id]);
  });

  test('getMemberIds devolve só os ids (alvos do Pub/Sub)', async () => {
    const { pool } = makePool([[/SELECT user_id FROM conversation_members/, { rows: [{ user_id: alice.id }, { user_id: bob.id }] }]]);
    expect(await new PgChatRepository(pool).getMemberIds(CONV)).toEqual([alice.id, bob.id]);
  });

  test('listUserConversations filtra por tipo e monta a última mensagem', async () => {
    const row = {
      id: CONV, type: 'group', name: 'g', created_at: T0,
      last_message_content: 'oi', last_message_sender: 'bob', last_message_at: new Date('2026-01-01T11:00:00Z'),
    };
    const semMsg = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', type: 'group', name: 'vazio', created_at: T0, last_message_content: null };
    const { pool, calls } = makePool([[/LEFT JOIN LATERAL/, { rows: [row, semMsg] }], HYDRATE]);
    const list = await new PgChatRepository(pool).listUserConversations(alice.id, 'group');

    expect(calls[0].sql).toMatch(/AND c\.type = \$2/);
    expect(calls[0].params).toEqual([alice.id, 'group']);
    expect(list[0].lastMessage).toEqual({ content: 'oi', senderUsername: 'bob', createdAt: row.last_message_at });
    expect(list[1].lastMessage).toBeNull();
  });

  test('listUserConversations sem filtro não inclui a cláusula de tipo', async () => {
    const { pool, calls } = makePool([[/LEFT JOIN LATERAL/, { rows: [] }]]);
    expect(await new PgChatRepository(pool).listUserConversations(alice.id)).toEqual([]);
    expect(calls[0].sql).not.toMatch(/c\.type = \$2/);
    expect(calls[0].params).toEqual([alice.id]);
  });
});

describe('PgChatRepository — estado pessoal de conversa', () => {
  test('hideConversation usa upsert por usuário sem apagar a conversa', async () => {
    const when = new Date('2026-01-01T12:00:00Z');
    const { pool, calls } = makePool([
      [/INSERT INTO conversation_user_state/, { rows: [] }],
      [/SELECT hidden_at, cleared_at/, { rows: [{ hidden_at: when, cleared_at: null }] }],
    ]);
    const state = await new PgChatRepository(pool).hideConversation(CONV, alice.id);
    expect(calls[0].sql).toMatch(/ON CONFLICT \(conversation_id, user_id\)/);
    expect(calls[0].params).toEqual([CONV, alice.id]);
    expect(state).toEqual({ hiddenAt: when, clearedAt: null });
  });

  test('clearConversation preserva hidden_at e atualiza somente cleared_at', async () => {
    const when = new Date('2026-01-01T13:00:00Z');
    const { pool, calls } = makePool([
      [/INSERT INTO conversation_user_state/, { rows: [] }],
      [/SELECT hidden_at, cleared_at/, { rows: [{ hidden_at: null, cleared_at: when }] }],
    ]);
    const state = await new PgChatRepository(pool).clearConversation(CONV, alice.id);
    expect(calls[0].sql).toMatch(/DO UPDATE SET cleared_at = EXCLUDED\.cleared_at/);
    expect(calls[0].params).toEqual([CONV, alice.id]);
    expect(state).toEqual({ hiddenAt: null, clearedAt: when });
  });

  test('getMessages de um usuário inclui filtro de cleared_at sem alterar o comportamento sem userId', async () => {
    const { pool, calls } = makePool([[/FROM messages m/, { rows: [] }]]);
    await new PgChatRepository(pool).getMessages(CONV, { limit: 10, userId: alice.id });
    expect(calls[0].sql).toMatch(/conversation_user_state/);
    expect(calls[0].sql).toMatch(/cus\.cleared_at/);
    expect(calls[0].params).toEqual([CONV, 10, alice.id]);
  });
});

describe('PgChatRepository — correções de concorrência e robustez', () => {
  test('o lock do par é o mesmo independentemente da ordem (A,B) ou (B,A)', async () => {
    const keys = [];
    for (const [x, y] of [[alice, bob], [bob, alice]]) {
      const { pool, client } = makePool([[/INSERT INTO conversations/, { rows: [{ id: CONV, type: 'direct', name: null, created_at: T0 }] }], HYDRATE]);
      await new PgChatRepository(pool).findOrCreateDirectConversation(x, y);
      const lock = client.query.mock.calls.find((c) => /pg_advisory_xact_lock/.test(c[0]));
      keys.push(lock[1][0]);
    }
    expect(keys[0]).toBe(keys[1]);
  });

  test('se o ROLLBACK também falhar, o erro original é o que sobe', async () => {
    const original = new Error('erro original');
    const { pool } = makePool([
      [/INSERT INTO conversations/, original],
      [/ROLLBACK/, new Error('conexão perdida')],
    ]);
    await expect(new PgChatRepository(pool).findOrCreateDirectConversation(alice, bob)).rejects.toBe(original);
  });

  test('listUserConversations hidrata todos os membros em UMA consulta (sem N+1)', async () => {
    const C2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { pool, calls } = makePool([
      [/FROM conversations c\s+JOIN conversation_members cm/, { rows: [
        { id: CONV, type: 'group', name: 'G1', created_at: T0, last_message_content: null },
        { id: C2, type: 'direct', name: null, created_at: T0, last_message_content: 'oi', last_message_sender: 'bob', last_message_at: T0 },
      ] }],
      [/conversation_id = ANY/, { rows: [
        { conversation_id: CONV, user_id: alice.id, username: 'alice', role: 'admin', joined_at: T0 },
        { conversation_id: C2, user_id: bob.id, username: 'bob', role: 'member', joined_at: T0 },
      ] }],
    ]);
    const list = await new PgChatRepository(pool).listUserConversations(alice.id);
    expect(calls).toHaveLength(2);
    expect(list[0].members.map((m) => m.username)).toEqual(['alice']);
    expect(list[1].members.map((m) => m.username)).toEqual(['bob']);
    expect(list[1].lastMessage).toMatchObject({ content: 'oi', senderUsername: 'bob' });
  });

  test('listUserConversations sem conversas não faz a consulta de membros', async () => {
    const { pool, calls } = makePool([]);
    expect(await new PgChatRepository(pool).listUserConversations(alice.id)).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
