# API do auth-service

Base URL (desenvolvimento): `http://localhost:3000` · Formato: JSON · Datas em ISO-8601 (UTC).

Toda resposta traz o header **`X-Served-By`** com o hostname da réplica que atendeu.

## Formato de erro

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Dados inválidos",
             "details": [{ "field": "password", "message": "..." }] } }
```

| HTTP | code | Quando |
|---|---|---|
| 400 | `VALIDATION_ERROR` / `INVALID_JSON` | corpo, query ou id inválidos |
| 401 | `MISSING_TOKEN` / `INVALID_TOKEN` / `TOKEN_EXPIRED` / `INVALID_CREDENTIALS` | falha de autenticação |
| 404 | `NOT_FOUND` | usuário, foto ou rota inexistente |
| 409 | `USERNAME_TAKEN` / `EMAIL_TAKEN` | cadastro duplicado |
| 413 | `PAYLOAD_TOO_LARGE` / `AVATAR_TOO_LARGE` | corpo ou foto acima do limite |
| 500 | `INTERNAL_ERROR` | erro inesperado (sem detalhes internos) |

## Endpoints

### `POST /auth/register`
Corpo:
```json
{ "username": "ana", "email": "ana@example.com", "password": "senha1234" }
```
- `username`: 3–30 caracteres, `[A-Za-z0-9_.-]`, único (sem distinção de maiúsculas).
- `email`: válido, único (sem distinção de maiúsculas), armazenado em minúsculas.
- `password`: 8–72 bytes, ao menos uma letra e um número.

**201**
```json
{ "user": { "id": "uuid", "username": "ana", "createdAt": "...", "email": "ana@example.com" } }
```

### `POST /auth/login`
Corpo: `{ "login": "ana" | "ana@example.com", "password": "senha1234" }`

**200**
```json
{ "token": "<jwt>", "tokenType": "Bearer", "expiresIn": 3600,
  "user": { "id": "uuid", "username": "ana", "createdAt": "...", "email": "..." } }
```
**401 `INVALID_CREDENTIALS`**: mesma resposta para usuário inexistente e senha incorreta.

### `GET /auth/me` 🔒
Perfil do dono do token (inclui e-mail e `avatarUrl`). **200** `{ "user": { id, username, createdAt, email, avatarUrl, avatarUpdatedAt } }`

### `PATCH /users/me` 🔒
Edita o próprio usuário. Exige a senha atual. Campos aceitos: `username`, `email`, `newPassword`; pelo menos um campo deve ser enviado.

```json
{ "username": "novo_nome", "email": "novo@example.com",
  "currentPassword": "senha-atual", "newPassword": "nova1234" }
```

**200** devolve um novo JWT e o usuário atualizado. Quando o username muda, o auth-service publica `user_updated` para as réplicas do chat-service.

### `DELETE /users/me` 🔒
Exclui a própria conta. Exige `currentPassword`.

```json
{ "currentPassword": "senha-atual" }
```

**200** `{ "deleted": true }`. Antes da remoção do banco, o usuário é colocado em `auth:deleted-users` no Redis para que tokens antigos sejam imediatamente rejeitados por auth e chat.

### `PUT /users/me/avatar` 🔒
Define/atualiza a foto. Corpo: `{ "dataUrl": "data:image/jpeg;base64,..." }`. O servidor aceita JPEG, PNG ou WebP, valida o conteúdo real e limita o arquivo a 512 KiB.

**200** `{ "user": { ..., "avatarUrl": "/users/<id>/avatar?v=..." } }`

### `DELETE /users/me/avatar` 🔒
Remove a foto de perfil. **200** retorna o usuário atualizado, agora sem `avatarUrl`.

### `GET /users/:id/avatar`
Entrega a imagem pública do usuário. Retorna 404 quando não existe foto.

### `GET /users` 🔒
Query: `limit` (1–100, padrão 20), `offset` (≥0), `q` (prefixo do username).

**200**
```json
{ "users": [{ "id": "uuid", "username": "ana", "createdAt": "..." }],
  "pagination": { "limit": 20, "offset": 0, "total": 1 } }
```

### `GET /users/:id` 🔒
`:id` deve ser UUID. **200** `{ "user": { id, username, createdAt, avatarUrl, avatarUpdatedAt } }` · **404** se não existir.

> Perfis públicos (`/users*`) **não** expõem e-mail, senha nem hash.

### `GET /health` · `GET /health/ready`
Liveness (200 se o processo está de pé) e readiness (200 se o banco responde, 503 caso contrário).
Use `/health/ready` nos health checks do balanceador (Fluxo 3).

🔒 = exige `Authorization: Bearer <token>`.

## Contrato do JWT (para o chat-service, Fluxo 2)

| Item | Valor |
|---|---|
| Algoritmo | HS256 |
| Segredo | variável `JWT_SECRET` (**o mesmo** em todas as réplicas de auth e chat) |
| `sub` | id (UUID) do usuário |
| `username` | nome do usuário |
| `iss` | `auth-service` (`JWT_ISSUER`) |
| `iat` / `exp` | emissão / expiração (padrão 1 h) |

O chat-service deve verificar assinatura, `iss` e `exp` **localmente**, sem chamar o auth-service a cada mensagem ou conexão WebSocket:

```js
jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'auth-service' })
```

Para WebSocket, validar o token no handshake (`/ws?token=...`) ou na primeira mensagem do protocolo.
Para resolver nomes a partir de ids, o chat pode chamar `GET /users/:id` ou `GET /users` repassando o token do usuário.

**Revogação distribuída:** a validação do JWT continua local para não criar uma chamada de rede por mensagem, mas a cada autenticação o auth/chat também consultam o conjunto Redis `auth:deleted-users`. A exclusão de conta publica `user_deleted`, permitindo limpar sockets, presença e estado do usuário nas réplicas do chat.
