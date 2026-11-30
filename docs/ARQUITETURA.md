# Arquitetura do Chat Distribuído

![Arquitetura](arquitetura_chat_distribuido.png)

## 1. Visão geral

| Camada | Componente | Papel |
|---|---|---|
| Entrada | **Nginx :8080** | Único ponto de entrada: serve o front-end, faz proxy REST e WebSocket e **balanceia a carga** entre as réplicas. |
| Serviço 1 | **auth-service** ×2 (`auth-1`, `auth-2`) | Cadastro, login (bcrypt), emissão de **JWT HS256**, consulta de usuários. Balanceamento **round-robin**. |
| Serviço 2 | **chat-service** ×2 (`chat-1`, `chat-2`) | Mensagens 1:1 e 1:N, grupos, histórico, **WebSocket** em tempo real. Balanceamento **least_conn**. |
| Dados | **PostgreSQL** (1 servidor, **1 banco por serviço**: `auth` e `chat`) | `auth`: usuários, credenciais e metadados da foto. `chat`: conversas, membros, mensagens (com `instance_id`) e estado pessoal por usuário. |
| Mensageria | **Redis Pub/Sub** (`chat:events` + `auth:user-events`) | Faz o *fan-out* de mensagens entre réplicas e distribui eventos de ciclo de vida do usuário. |
| Presença | **Redis** (`chat:presence:*`) | Mantém presença efêmera compartilhada entre as réplicas, renovada por heartbeat e protegida por TTL. |
| Fotos de perfil | **Armazenamento compartilhado de avatars** + PostgreSQL | Os arquivos ficam em volume/diretório compartilhado; o banco guarda apenas nome, MIME e tamanho. |
| Cliente | **Front-end** (HTML/CSS/JS puro) | Conversas, Contatos, grupos, perfil, foto, tema claro/escuro; fala só com o Nginx (mesma origem). |

Requisitos do trabalho → onde estão atendidos:

| Requisito | Solução |
|---|---|
| Microsserviços independentes | `auth-service` e `chat-service`: código, banco e deploy separados; só compartilham `JWT_SECRET`/`JWT_ISSUER`. |
| Comunicação assíncrona/tempo real | WebSocket em `/ws` + Redis Pub/Sub. |
| Banco de dados | PostgreSQL (usuários, grupos, participantes, data/hora e mensagens). |
| Replicação e balanceamento | 2 réplicas de cada serviço atrás do Nginx; `X-Served-By` e `instance_id` provam qual réplica atendeu. |
| Alta disponibilidade | Failover passivo (`max_fails`/`fail_timeout` + `proxy_next_upstream`); o front-end reconecta sozinho. |
| Escalabilidade horizontal | Serviços *stateless*: adicionar réplica = nova linha no `upstream`. O Pub/Sub garante entrega entre réplicas. |
| CRUD de usuário | `PATCH /users/me`, `DELETE /users/me`, perfil e foto; edição gera novo JWT e eventos distribuídos. |
| Perfil | Foto opcional, pública via `/users/:id/avatar`, armazenada de forma compartilhada para todas as réplicas do auth-service. |

## 2. Decisões de projeto

1. **Autenticação sem chamada de rede entre serviços.** O auth-service assina o JWT; o chat-service valida a assinatura localmente. Não há acoplamento em tempo de execução (o chat continua funcionando mesmo se o auth cair, para quem já tem token).
2. **Serviços stateless.** Nenhum estado de sessão em memória que precise ser compartilhado — exceto o mapa "usuário → sockets abertos", que é local por design e resolvido pelo Pub/Sub (item 4).
3. **Um banco por serviço.** Cada serviço é dono do seu schema e aplica as próprias migrações no boot (com `pg_advisory_lock`, para réplicas subindo ao mesmo tempo). O chat guarda `user_id`/`username` **sem chave estrangeira** para a tabela de usuários (bancos independentes).
4. **Presença distribuída no Redis.** O mapa local de sockets continua existindo apenas para entregar eventos à réplica correta; o estado `online/offline` é mantido no Redis por conexão, com TTL e heartbeat. Assim, uma consulta em `chat-1` consegue saber que um usuário conectado em `chat-2` está online.
5. **Pub/Sub para multi-réplica.** Alice pode estar no `chat-1` e Bob no `chat-2`. O serviço que recebe a mensagem (a) grava no PostgreSQL, (b) publica `{targetUserIds, payload}` no Redis. **Todas** as réplicas recebem o evento e entregam aos sockets que têm localmente.
6. **Persistir antes de publicar.** Se o Redis falhar, a mensagem já está salva (histórico) e o envio não retorna erro — evita reenvio duplicado pelo cliente.
7. **Estado de conversa por usuário.** A tabela `conversation_user_state` guarda `hidden_at` e `cleared_at`; apagar/limpar para si nunca executa `DELETE` em `messages`.
8. **least_conn no chat, round-robin no auth.** WebSockets são conexões longas (distribuir por nº de conexões equilibra melhor); login é requisição curta e uniforme.
9. **Ciclo de vida distribuído do usuário.** O auth-service usa Redis para publicar `user_updated` e `user_deleted`. O chat-service assina esses eventos, atualiza snapshots de nomes, remove estado de um usuário excluído, limpa presença e encerra seus sockets. Isso fecha a lacuna existente quando um JWT ainda estaria criptograficamente válido após a exclusão da conta.
10. **Foto compartilhada entre réplicas.** O banco armazena apenas metadados do avatar. No modo nativo, as duas réplicas usam `auth-service/data/avatars`; no Docker, o volume nomeado `auth_avatars_data` é montado nas duas. Em uma implantação multi-host, esse diretório deve ser substituído por object storage/volume distribuído.

## 3. Fluxos principais

**Login e conexão**
```
Navegador ──POST /auth/login──▶ Nginx ──▶ auth-N ──▶ banco auth   (valida bcrypt, emite JWT)
Navegador ◀── { token } ───────────────────────────────────────────
Navegador ──WS /ws?token=JWT──▶ Nginx ──▶ chat-M   (valida JWT; registra o socket do usuário)
```

**Mensagem em tempo real (réplicas diferentes)**
```
Alice ──WS {message}──▶ chat-1 ──INSERT──▶ banco chat
                          └──PUBLISH chat:events──▶ Redis ──▶ chat-1 e chat-2
                                                               └─▶ chat-2 entrega ao socket do Bob
Alice ◀── {message_sent} (confirmação)           Bob ◀── {message_received}
```

**Grupos**: `POST /groups` (criador = admin) → evento `group_created` para todos os membros. Mensagem de grupo = persistir uma vez + publicar para todos os membros. Entrar/sair gera `user_joined`/`user_left`. O menu da conversa também permite limpar o histórico somente para o usuário atual.

**Edição de usuário**: `PATCH /users/me` verifica a senha atual, pode alterar username/e-mail/senha, gera um novo JWT e publica `user_updated` para as réplicas do chat. O chat atualiza `conversation_members.username` e `messages.sender_username`, além de refletir o novo nome nos sockets do próprio usuário.

**Exclusão de usuário**: `DELETE /users/me` verifica a senha atual, marca o usuário como excluído no Redis antes de remover a linha do auth DB, publica `user_deleted` e apaga/anonimiza seu estado no chat. Tokens antigos passam a ser recusados pelo auth-service e chat-service porque ambos consultam o conjunto `auth:deleted-users`.

**Foto de perfil**: o front-end comprime a imagem para JPEG e envia `PUT /users/me/avatar`; o auth-service valida magic bytes/tamanho, grava o arquivo e persiste os metadados. Outros usuários obtêm a foto pela URL pública `/users/:id/avatar`.

## 4. Contratos

REST (via Nginx): `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `PATCH /users/me`, `DELETE /users/me`, `PUT|DELETE /users/me/avatar`, `GET /users/:id/avatar`, `GET /users?q=&limit=&offset=`, `POST /messages`, `POST /conversations/direct`, `GET /conversations`, `GET /conversations/:id/messages`, `POST /conversations/:id/clear`, `DELETE /conversations/:id/me`, `GET /presence/users/:userId/status`, `POST|GET /groups`, `POST /groups/:id/members`, `DELETE /groups/:id/members/:userId`.

Eventos Redis (`auth:user-events`): `user_updated`, `user_deleted`. Esses eventos permitem que o estado do usuário permaneça coerente entre as réplicas sem o chat-service precisar fazer uma chamada síncrona ao auth-service para cada mensagem.

WebSocket `/ws?token=…`: cliente → `{type:"message", conversationId | recipient | recipients, content, clientMsgId}`; servidor → `connected`, `message_sent`, `message_received`, `group_created`, `user_joined`, `user_left`, `error`.

## 5. Como cada teste do plano é coberto

| Plano | Onde |
|---|---|
| **Unitários** | `auth-service/tests/unit` (credenciais, JWT, validação, repositório), `chat-service/tests/unit` (regras de negócio, persistência, JWT, WebSocket, Pub/Sub, presença, estado pessoal), `frontend/tests` (UI em jsdom). |
| **Integração** | `load-test/integration-test.js` (auth → JWT → chat → WebSocket em réplicas distintas → grupo → histórico) e `load-test/frontend-integration-test.js` (front-end real ↔ serviços via Nginx). |
| **Carga/concorrência** | `load-test/load-test.js`: 100 usuários, 20 grupos; compara 2 réplicas × 1 réplica (`results/*.json`). |
| **Disponibilidade** | `load-test/failover-test.sh`: derruba uma réplica, valida continuidade, restaura. |

## 6. Limitações conhecidas (para citar no relatório)

- PostgreSQL e Redis são instâncias únicas (ponto único de falha); replicá-los está fora do escopo.
- Failover do Nginx é **passivo**: a primeira requisição após a queda pode ser refeita em outra réplica; WebSockets da réplica que caiu são perdidos (o front-end reconecta com *backoff* e ressincroniza o histórico).
- O chat-service confia no `username` enviado pelo cliente ao adicionar membros (não consulta o auth-service). Em produção, validar via `GET /users/:id`.
- No modo atual, a foto de perfil usa armazenamento compartilhado no mesmo host. Para várias máquinas, substitua por armazenamento de objetos/volume distribuído.
- Sem *rate limiting* no login e sem paginação por rolagem no histórico (carrega as 100 mensagens mais recentes).
- Mensagens não têm confirmação de leitura nem indicador de digitação.
- Presença `lastSeen` é aproximada pelo último heartbeat caso uma réplica morra abruptamente; o TTL garante que o usuário não permaneça online indefinidamente.

## 7. Solução de problemas (WSL)

| Sintoma | Causa / correção |
|---|---|
| `bad interpreter: /bin/bash^M` | Finais de linha CRLF: `sed -i 's/\r$//' scripts/*.sh load-test/*.sh` (ou `dos2unix`). |
| `service postgresql start` não faz nada | WSL sem systemd: use `sudo service postgresql start` (o script já faz). |
| Porta 8080 ocupada | `PORT=8090 bash scripts/native.sh start` e `BASE_URL=http://localhost:8090` nos testes. |
| Acessar do Windows | `http://localhost:8080` funciona no navegador do Windows (WSL2 encaminha localhost). |
| `npm ci` lento | Projeto está em `/mnt/c/...`: copie para `~/`. |
| Resetar dados da demo | `bash scripts/native.sh reset-db && bash scripts/native.sh start`. |


## Docker

O Docker é uma camada de empacotamento e execução da mesma arquitetura lógica do modo nativo. Ele não substitui os microsserviços nem cria escalabilidade automática por si só.

A stack `docker compose` sobe: 1 PostgreSQL, 1 Redis, 2 réplicas de `auth-service`, 2 réplicas de `chat-service`, 1 front-end estático e 1 Nginx como ponto de entrada. Os volumes `postgres_data`, `redis_data` e `auth_avatars_data` preservam dados entre reinícios.

As migrações são executadas pelos próprios serviços no primeiro start. Como há duas réplicas de cada serviço, cada banco usa um `pg_advisory_lock` para impedir que duas instâncias apliquem a mesma migration simultaneamente.

Comandos principais:

```bash
bash scripts/setup-wsl.sh --docker
bash scripts/docker.sh config
bash scripts/docker.sh start
bash scripts/docker.sh status
bash scripts/docker.sh logs nginx
bash scripts/demo.sh --docker
```

O modo nativo continua disponível por `scripts/native.sh`; os dois modos usam o mesmo código da aplicação e a mesma topologia lógica.
