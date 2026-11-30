/**
 * Teste de integração ponta a ponta, sempre através do load balancer (Nginx).
 *  1. Cadastro/login no auth-service e uso do JWT no chat-service (segredo compartilhado)
 *  2. Balanceamento: as respostas (X-Served-By) vêm de réplicas diferentes
 *  3. Entrega em tempo real ENTRE RÉPLICAS do chat-service (WebSocket + Redis Pub/Sub)
 *  4. Grupo (REST), mensagem em grupo e histórico persistido (PostgreSQL)
 *
 * ALLOW_SAME_INSTANCE=true: não exige réplicas distintas (usado no failover, com uma réplica fora).
 */
const { http, registerAndLogin, connectWS, sleep } = require('./lib');

const ALLOW_SAME = process.env.ALLOW_SAME_INSTANCE === 'true';
let step = 0;
const ok = (msg) => console.log(`[OK] ${++step}. ${msg}`);
function assert(cond, msg) { if (!cond) throw new Error(msg); }

function waitFor(ws, predicate, label, ms = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMsg); reject(new Error(`timeout: ${label}`)); }, ms);
    function onMsg(raw) {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) { clearTimeout(timer); ws.off('message', onMsg); resolve(msg); }
    }
    ws.on('message', onMsg);
  });
}

// Conecta o cliente B até cair em uma réplica diferente da de A (least_conn tende a alternar).
// Conexões "descartadas" ficam abertas durante as tentativas para pesar no least_conn.
async function connectOnOtherInstance(token, avoid, attempts = 10) {
  const held = [];
  for (let i = 0; i < attempts; i++) {
    const ws = await connectWS(token);
    if (ws.instance !== avoid) return { ws, held };
    held.push(ws);
  }
  held.forEach((w) => w.close());
  return null;
}

async function run() {
  console.log('=== Teste de integração distribuída (via load balancer) ===');

  const alice = await registerAndLogin('alice');
  const bob = await registerAndLogin('bob');
  const carol = await registerAndLogin('carol');
  ok('3 usuários cadastrados e autenticados no auth-service');

  const me = await http('GET', '/auth/me', { token: alice.token });
  assert(me.status === 200, `/auth/me HTTP ${me.status}`);
  const history = await http('GET', '/conversations', { token: alice.token });
  assert(history.status === 200, `JWT do auth-service rejeitado pelo chat-service: HTTP ${history.status}`);
  ok('JWT emitido pelo auth-service aceito pelo chat-service (segredo compartilhado)');

  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    const r = await http('GET', '/conversations', { token: alice.token });
    if (r.served) seen.add(r.served);
  }
  console.log(`     réplicas do chat-service que responderam: ${[...seen].join(', ')}`);
  if (!ALLOW_SAME) assert(seen.size > 1, 'o load balancer não distribuiu o REST entre réplicas');
  ok(`balanceamento REST (${seen.size} réplica(s) atendendo)`);

  // --- tempo real entre réplicas
  const wsA = await connectWS(alice.token);
  let wsB; let extra = [];
  if (ALLOW_SAME) {
    wsB = await connectWS(bob.token);
  } else {
    const r = await connectOnOtherInstance(bob.token, wsA.instance);
    assert(r, 'não foi possível conectar Bob em réplica diferente de Alice (há 2 réplicas de chat no ar?)');
    wsB = r.ws; extra = r.held;
  }
  console.log(`     Alice → ${wsA.instance} | Bob → ${wsB.instance}`);
  ok('WebSocket autenticado nas duas pontas');

  const text = `ola bob ${Date.now()}`;
  const delivered = waitFor(wsB, (m) => m.type === 'message_received' && m.message.content === text, 'mensagem 1:1 via Pub/Sub');
  wsA.send(JSON.stringify({ type: 'message', recipient: bob.user, content: text, clientMsgId: 'it-1' }));
  const ack = await waitFor(wsA, (m) => m.type === 'message_sent' && m.clientMsgId === 'it-1', 'ack do remetente');
  const got = await delivered;
  assert(got.message.senderId === alice.user.id, 'remetente incorreto');
  if (!ALLOW_SAME) assert(wsA.instance !== wsB.instance, 'teste cross-replica inválido: mesma réplica');
  ok(`mensagem 1:1 entregue em tempo real (${wsA.instance} → ${wsB.instance}) e confirmada ao remetente`);

  // --- grupo + histórico
  const g = await http('POST', '/groups', { token: alice.token, body: { name: `grupo-${Date.now()}`, members: [bob.user, carol.user] } });
  assert(g.status === 201, `criar grupo: HTTP ${g.status} ${JSON.stringify(g.body)}`);
  const groupId = g.body.group?.id || g.body.id;
  assert(groupId, 'resposta de /groups sem id');
  const groupMsg = `msg de grupo ${Date.now()}`;
  const inGroup = waitFor(wsB, (m) => m.type === 'message_received' && m.message.content === groupMsg, 'mensagem de grupo');
  wsA.send(JSON.stringify({ type: 'message', conversationId: groupId, content: groupMsg }));
  await inGroup;
  ok('mensagem de grupo entregue entre réplicas');

  const hist = await http('GET', `/conversations/${groupId}/messages`, { token: carol.token });
  assert(hist.status === 200 && hist.body.messages.some((m) => m.content === groupMsg), 'histórico não contém a mensagem de grupo');
  const denied = await http('GET', `/conversations/${groupId}/messages`, { token: (await registerAndLogin('eve')).token });
  assert(denied.status === 403, `não-membro deveria receber 403, recebeu ${denied.status}`);
  ok('histórico persistido no PostgreSQL; não-membro recebe 403');

  [wsA, wsB, ...extra].forEach((w) => w.close());
  await sleep(100);
  console.log('=== Integração concluída com sucesso ===');
}

run().then(() => process.exit(0)).catch((err) => { console.error('[FALHA]', err.message); process.exit(1); });
