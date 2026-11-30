/**
 * Teste de carga: USERS usuários simultâneos distribuídos em GROUPS grupos (padrão 100 / 20),
 * cada um enviando MSGS mensagens pelo WebSocket. Tudo passa pelo load balancer.
 *
 * Métricas:
 *  - latência de confirmação (ack): envio → {type:'message_sent'} (persistido no PostgreSQL)
 *  - latência ponta a ponta: envio → entrega a OUTRO membro do grupo (via Redis Pub/Sub)
 *  - throughput (msg/s), taxa de entrega e erros
 *
 * Variáveis: USERS, GROUPS, MSGS, MSG_INTERVAL_MS, LABEL (rótulo do relatório, ex.: "1-replica").
 * Saída adicional em load-test/results/<LABEL>.json
 */
const fs = require('fs');
const path = require('path');
const { BASE_URL, http, registerAndLogin, connectWS, sleep, percentile } = require('./lib');

const USERS = parseInt(process.env.USERS || '100', 10);
const GROUPS = parseInt(process.env.GROUPS || '20', 10);
const MSGS = parseInt(process.env.MSGS || '5', 10);
const INTERVAL = parseInt(process.env.MSG_INTERVAL_MS || '200', 10);
const LABEL = process.env.LABEL || 'run';
const BATCH = 10; // cadastros em lotes (bcrypt é CPU-bound e há limite de portas efêmeras)

const ackLat = [];
const e2eLat = [];
let sent = 0, acked = 0, delivered = 0, expectedDeliveries = 0, errors = 0;

async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

async function main() {
  console.log(`=== Teste de carga: ${USERS} usuários | ${GROUPS} grupos | ${MSGS} msgs/usuário | alvo ${BASE_URL} ===`);

  // 1. Cadastro + login
  let t0 = Date.now();
  const users = await inBatches([...Array(USERS).keys()], BATCH, (i) => registerAndLogin(`lt${i}`));
  console.log(`[1/4] ${users.length} usuários autenticados em ${Date.now() - t0} ms`);

  // 2. Grupos: o 1º usuário de cada grupo cria o grupo com todos os membros
  const buckets = Array.from({ length: GROUPS }, () => []);
  users.forEach((u, i) => buckets[i % GROUPS].push(u));
  const groups = await Promise.all(buckets.map(async (members, g) => {
    const res = await http('POST', '/groups', {
      token: members[0].token,
      body: { name: `carga-${LABEL}-${g}-${Date.now().toString(36)}`, members: members.slice(1).map((m) => m.user) },
    });
    if (res.status !== 201) throw new Error(`criar grupo ${g}: HTTP ${res.status} ${JSON.stringify(res.body)}`);
    return { id: res.body.group.id, members };
  }));
  console.log(`[2/4] ${groups.length} grupos criados`);

  // 3. Conexões WebSocket simultâneas
  const instances = {};
  const clients = [];
  await inBatches(groups.flatMap((g) => g.members.map((m) => ({ g, m }))), 25, async ({ g, m }) => {
    try {
      const ws = await connectWS(m.token, { timeoutMs: 15000 });
      instances[ws.instance] = (instances[ws.instance] || 0) + 1;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        const now = Date.now();
        if (msg.type === 'message_sent' && msg.clientMsgId?.startsWith('lt|')) {
          acked++; ackLat.push(now - Number(msg.clientMsgId.split('|')[2]));
        } else if (msg.type === 'message_received' && msg.message?.content?.startsWith('lt|')) {
          if (msg.message.senderId !== m.user.id) { delivered++; e2eLat.push(now - Number(msg.message.content.split('|')[2])); }
        } else if (msg.type === 'error') {
          errors++;
        }
      });
      ws.on('error', () => errors++);
      clients.push({ ws, g, m });
    } catch { errors++; }
  });
  console.log(`[3/4] ${clients.length}/${USERS} WebSockets conectados. Distribuição por réplica:`, instances);

  // 4. Envio
  t0 = Date.now();
  await Promise.all(clients.map(async ({ ws, g, m }, idx) => {
    await sleep((idx % 10) * 20); // pequeno espalhamento do início
    for (let n = 0; n < MSGS; n++) {
      const stamp = Date.now();
      ws.send(JSON.stringify({ type: 'message', conversationId: g.id, content: `lt|${m.user.id.slice(0, 8)}-${n}|${stamp}`, clientMsgId: `lt|${n}|${stamp}` }));
      sent++;
      expectedDeliveries += g.members.length - 1;
      await sleep(INTERVAL);
    }
  }));

  // aguarda entregas pendentes (até 10 s)
  const deadline = Date.now() + 10000;
  while ((acked < sent || delivered < expectedDeliveries) && Date.now() < deadline) await sleep(100);
  const elapsed = (Date.now() - t0) / 1000;
  clients.forEach(({ ws }) => ws.close());

  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const r = {
    label: LABEL, users: USERS, groups: GROUPS, connected: clients.length, instances,
    messagesSent: sent, acked, deliveriesExpected: expectedDeliveries, deliveriesReceived: delivered,
    deliveryRatePct: expectedDeliveries ? +(100 * delivered / expectedDeliveries).toFixed(2) : 0,
    errors, durationS: +elapsed.toFixed(2), throughputMsgS: +(sent / elapsed).toFixed(1),
    ackMs: { avg: +avg(ackLat).toFixed(1), p95: percentile(ackLat, 95), p99: percentile(ackLat, 99) },
    e2eMs: { avg: +avg(e2eLat).toFixed(1), p95: percentile(e2eLat, 95), p99: percentile(e2eLat, 99) },
  };
  console.log('\n[4/4] Resultados');
  console.table({
    'Mensagens enviadas': r.messagesSent, 'Confirmadas (ack)': r.acked,
    'Entregas esperadas / recebidas': `${r.deliveriesExpected} / ${r.deliveriesReceived} (${r.deliveryRatePct}%)`,
    'Erros': r.errors, 'Throughput (msg/s)': r.throughputMsgS,
    'Ack avg / P95 / P99 (ms)': `${r.ackMs.avg} / ${r.ackMs.p95} / ${r.ackMs.p99}`,
    'Ponta a ponta avg / P95 / P99 (ms)': `${r.e2eMs.avg} / ${r.e2eMs.p95} / ${r.e2eMs.p99}`,
  });
  fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'results', `${LABEL}.json`), JSON.stringify(r, null, 2));

  const failed = r.errors > 0 || r.acked < r.messagesSent || r.deliveryRatePct < 100 || clients.length < USERS;
  if (failed) console.error('[FALHA] houve erros, mensagens sem ack ou entregas perdidas');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('[FALHA]', e.message); process.exit(1); });
