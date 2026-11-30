/**
 * Integração Front-end ↔ back-end, através do load balancer (Nginx).
 *
 * Carrega a página REAL servida em BASE_URL, executa o app.js REAL num DOM (jsdom) e opera a
 * interface como dois usuários (duas "abas"): cadastro, login, conversa 1:1, grupo e mensagens em
 * tempo real via WebSocket. Nada do back-end é simulado.
 *
 * ALLOW_SAME_INSTANCE=true: não exige que as duas abas estejam em réplicas diferentes do chat-service.
 */
const { JSDOM } = require('jsdom');
const { BASE_URL, sleep } = require('./lib');

const ALLOW_SAME = process.env.ALLOW_SAME_INSTANCE === 'true';
let step = 0;
const ok = (m) => console.log(`[OK] ${++step}. ${m}`);
function assert(c, m) { if (!c) throw new Error(m); }

async function waitUntil(fn, label, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(50);
  }
  const text = typeof label === 'function' ? label() : label;
  throw new Error(`timeout: ${text}${last instanceof Error ? ` (${last.message})` : ''}`);
}

// ---------- uma "aba" do navegador ----------
async function openTab(name) {
  const sockets = [];
  const dom = await JSDOM.fromURL(`${BASE_URL}/`, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      // jsdom não traz fetch nem <dialog>.showModal: injeta o fetch do Node e um polyfill mínimo.
      window.fetch = (url, opts) => fetch(new URL(url, window.location.href), opts);
      window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
      window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
      // registra a réplica informada pelo chat-service em cada conexão WebSocket
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(...a) {
          super(...a);
          sockets.push(this);
          this.addEventListener('message', (e) => {
            try { const m = JSON.parse(e.data); if (m.type === 'connected') this.instance = m.instance; } catch { /* ignora */ }
          });
        }
      };
      window.WebSocket.OPEN = Native.OPEN;
    },
  });
  const { window } = dom;
  const { document } = window;
  await waitUntil(() => document.readyState === 'complete' && document.getElementById('auth-view'), `${name}: página carregada`);
  const $ = (id) => document.getElementById(id);
  const text = (id) => $(id).textContent;
  const visible = (id) => !$(id).classList.contains('hidden');
  const fill = (id, v) => { $(id).value = v; };
  const submit = (formId) => $(formId).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const convItems = () => [...document.querySelectorAll('#conversation-list .conv-item')];
  const currentSocket = () => sockets.at(-1);
  return { name, dom, window, document, $, text, visible, fill, submit, click, convItems, sockets, currentSocket };
}

async function register(tab, username, password) {
  tab.click(tab.$('tab-register'));
  tab.fill('reg-username', username);
  tab.fill('reg-email', `${username}@example.com`);
  tab.fill('reg-password', password);
  tab.fill('reg-password-confirm', password);
  tab.submit('register-form');
  await waitUntil(() => tab.visible('chat-view'), () => `${tab.name}: entrar na tela de chat após cadastro (mensagem de erro na UI: "${tab.text('auth-error')}")`);
  await waitUntil(() => tab.text('ws-status') === 'Online', `${tab.name}: WebSocket online`);
  await waitUntil(() => tab.currentSocket()?.instance, `${tab.name}: réplica identificada`);
}

async function openDirectModalAndPick(tab, username) {
  tab.click(tab.$('btn-new-direct'));
  const box = await waitUntil(() => {
    const el = [...tab.document.querySelectorAll('#direct-users-list input')].find((i) => i.dataset.username === username);
    return el || null;
  }, `${tab.name}: ${username} aparece na lista de destinatários (GET /users)`);
  box.checked = true;
}

async function run() {
  console.log(`=== Integração front-end ↔ back-end via ${BASE_URL} ===`);
  const pw = 'senha12345';
  const id = Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 4);
  // prefixo "aa": a lista de usuários do front-end vem ordenada por nome e limitada a 100
  const nameA = `aaui_a${id}`.slice(0, 30);
  const nameB = `aaui_b${id}`.slice(0, 30);

  // ----- 1. Arquivos estáticos e contrato HTML ↔ JS
  const indexRes = await fetch(`${BASE_URL}/`);
  const html = await indexRes.text();
  assert(indexRes.status === 200 && /text\/html/.test(indexRes.headers.get('content-type') || ''), 'GET / não serviu HTML');
  const js = await (await fetch(`${BASE_URL}/app.js`)).text();
  const cssRes = await fetch(`${BASE_URL}/styles.css`);
  const css = await cssRes.text();
  assert(cssRes.status === 200 && /text\/css/.test(cssRes.headers.get('content-type') || ''), 'styles.css não servido como CSS');
  assert(/<meta[^>]+name="viewport"/.test(html), 'falta <meta viewport> (responsividade)');
  assert(/@media/.test(css), 'styles.css não tem media queries');
  const ids = [...new Set([...js.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]))];
  const missing = ids.filter((i) => !html.includes(`id="${i}"`));
  assert(missing.length === 0, `app.js referencia ids inexistentes no HTML: ${missing.join(', ')}`);
  ok(`HTML/CSS/JS servidos pelo Nginx; viewport + media query presentes; ${ids.length} ids do app.js existem no HTML`);

  // ----- 2. Login inválido mostra erro (sem derrubar a tela)
  const a = await openTab('Aba A');
  assert(a.visible('auth-view') && !a.visible('chat-view'), 'estado inicial deveria mostrar só a tela de autenticação');
  a.fill('login-input', 'usuario-que-nao-existe');
  a.fill('login-password', 'qualquercoisa1');
  a.submit('login-form');
  await waitUntil(() => a.text('auth-error').length > 0, 'mensagem de erro no login inválido');
  assert(a.visible('auth-view'), 'login inválido não deveria entrar no chat');
  ok(`login inválido → "${a.text('auth-error')}" e permanece na tela de autenticação`);

  // ----- 3. Cadastro pelo formulário → auth-service → JWT → WebSocket do chat-service
  await register(a, nameA, pw);
  assert(a.text('current-user-name') === nameA, 'nome do usuário não aparece no cabeçalho');
  const b = await openTab('Aba B');
  await register(b, nameB, pw);
  ok(`cadastro + login pela UI; WebSocket online (A → ${a.currentSocket().instance}, B → ${b.currentSocket().instance})`);

  // ----- 4. Abas em réplicas diferentes do chat-service (força reconexão da aba B, se necessário)
  if (!ALLOW_SAME) {
    for (let i = 0; i < 6 && b.currentSocket().instance === a.currentSocket().instance; i++) {
      const before = b.sockets.length;
      b.currentSocket().close(); // o app.js reconecta sozinho após 2,5 s
      await waitUntil(() => b.sockets.length > before && b.currentSocket().instance, 'B reconectou', 15000);
    }
    assert(a.currentSocket().instance !== b.currentSocket().instance, 'não foi possível colocar as abas em réplicas distintas');
  }
  console.log(`     A → ${a.currentSocket().instance} | B → ${b.currentSocket().instance}`);
  ok('abas A e B em réplicas do chat-service ' + (ALLOW_SAME ? '(mesma réplica permitida)' : 'distintas'));

  // ----- 5. Conversa 1:1 pela UI
  const first = `oi ${nameB}, tudo bem? ${Date.now()}`;
  await openDirectModalAndPick(a, nameB);
  a.fill('direct-first-msg', first);
  a.submit('form-direct');
  await waitUntil(() => a.document.querySelector('#messages-box .msg.mine')?.textContent.includes(first), 'A vê a própria mensagem após POST /messages');
  assert(a.text('active-conv-title') === nameB, `título da conversa de A deveria ser "${nameB}"`);
  ok('A cria conversa 1:1 (POST /messages) e a conversa abre com a mensagem no histórico');

  await waitUntil(() => b.convItems().some((el) => el.textContent.includes(first)), 'B recebe a nova conversa em tempo real (WebSocket)');
  ok(`B vê a conversa na lista, sem recarregar (evento do WebSocket, ${a.currentSocket().instance} → ${b.currentSocket().instance})`);

  b.click(b.convItems().find((el) => el.textContent.includes(first)));
  await waitUntil(() => b.document.querySelector('#messages-box')?.textContent.includes(first), 'B carrega o histórico (GET /conversations/:id/messages)');
  assert(!b.$('message-input').disabled, 'campo de mensagem deveria estar habilitado');
  ok('B abre a conversa e o histórico persistido é exibido');

  const reply = `resposta de ${nameB} ${Date.now()}`;
  b.fill('message-input', reply);
  b.submit('message-form');
  await waitUntil(() => a.document.querySelector('#messages-box')?.textContent.includes(reply), 'A recebe a resposta em tempo real');
  ok(`resposta de B aparece na tela de A em tempo real (${b.currentSocket().instance} → ${a.currentSocket().instance})`);

  // ----- 6. Grupo pela UI
  const groupName = `grupo-ui-${id}`;
  a.click(a.$('btn-new-group'));
  const chk = await waitUntil(() => [...a.document.querySelectorAll('#group-users-list input')].find((i) => i.dataset.username === nameB), 'B na lista de participantes do grupo');
  chk.checked = true;
  a.fill('group-name-input', groupName);
  a.submit('form-group');
  await waitUntil(() => a.text('active-conv-title') === `# ${groupName}`, 'A abre o grupo criado');
  assert(a.text('active-conv-members').includes(nameA) && a.text('active-conv-members').includes(nameB), 'membros do grupo no cabeçalho');
  await waitUntil(() => b.convItems().some((el) => el.textContent.includes(`# ${groupName}`)), 'B recebe o grupo em tempo real (group_created)');
  ok('grupo criado pela UI; participante recebe o grupo em tempo real');

  const gmsg = `msg no grupo ${Date.now()}`;
  a.fill('message-input', gmsg);
  a.submit('message-form');
  await waitUntil(() => b.convItems().some((el) => el.textContent.includes(gmsg)), 'B vê a prévia da mensagem do grupo');
  b.click(b.convItems().find((el) => el.textContent.includes(`# ${groupName}`)));
  await waitUntil(() => b.document.querySelector('#messages-box')?.textContent.includes(gmsg), 'B carrega o histórico do grupo');
  ok('mensagem de grupo entregue e persistida (prévia na lista + histórico)');

  // ----- 7. Sessão persiste no navegador (localStorage) e o token é aceito pelo back-end
  const token = a.window.localStorage.getItem('chat_token');
  assert(token, 'token JWT não foi guardado no localStorage');
  const me = await fetch(`${BASE_URL}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  assert(me.status === 200, `/auth/me com o token do navegador: HTTP ${me.status}`);
  ok('token guardado pelo front-end é aceito pelo auth-service');

  a.window.close(); b.window.close();
  console.log('=== Integração front-end ↔ back-end concluída com sucesso ===');
}

run().then(() => process.exit(0)).catch((e) => { console.error('[FALHA]', e.message); process.exit(1); });
