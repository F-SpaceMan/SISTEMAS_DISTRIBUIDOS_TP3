# auth-service (Fluxo 1)

Microsserviço de **identidade e usuários** do sistema de chat distribuído: cadastro, login, JWT, middleware de autenticação e consulta de usuários. Stateless, pronto para rodar em múltiplas réplicas sobre o mesmo PostgreSQL.

- Stack: Node.js 20 · Express 4 · PostgreSQL 16 · bcryptjs · jsonwebtoken · zod · Jest/Supertest
- API completa e contrato do JWT: [`../docs/api-auth.md`](../docs/api-auth.md)

## Executar com Docker

Este serviço faz parte do projeto unificado: o `docker-compose.yml` da **raiz** sobe 2 réplicas
do auth-service, 2 do chat-service, PostgreSQL, Redis e o Nginx (porta 8080). Veja o [README principal](../README.md).

## Executar localmente

```bash
cp .env.example .env          # ajuste DATABASE_URL e JWT_SECRET
npm install
npm start                     # aplica as migrações automaticamente (RUN_MIGRATIONS=true)
```

## Testes

```bash
npm test                 # unitários + integração (não precisam de banco)
npm run test:unit
npm run test:integration
npm run test:coverage
```

Os testes usam um repositório em memória com o mesmo contrato do repositório PostgreSQL; o repositório PostgreSQL é testado com um pool simulado (mapeamento de colunas, tratamento de violação de unicidade, escape de `LIKE`).
Nas integrações, duas instâncias da aplicação compartilhando repositório e segredo validam que o token emitido por uma réplica é aceito pela outra.

## Estrutura

```
src/
├── config/        configuração (env) e pool do PostgreSQL
├── routes/        mapeamento rota → middlewares → controller
├── controllers/   camada HTTP (sem regra de negócio)
├── services/      regra de negócio: authService, userService, passwordService, tokenService
├── repositories/  acesso a dados: PgUserRepository (+ versão em memória p/ testes)
├── models/        projeções públicas/privadas do usuário (nunca expõem hash)
├── middlewares/   authenticate (Bearer JWT), validate (zod), errorHandler
├── validators/    schemas de entrada
├── db/            runner de migrações (com advisory lock)
├── app.js         composição da aplicação (injeção de dependências)
└── server.js      bootstrap: banco, migrações, HTTP, shutdown gracioso
migrations/        SQL versionado
tests/             unit/ e integration/
```

## Decisões de projeto

- **Stateless por design**: nenhuma sessão em memória; a identidade vem do JWT (HS256) assinado com um segredo compartilhado. Qualquer réplica valida qualquer token.
- **Senhas**: bcrypt (custo configurável, padrão 10), salt por hash; limite de 72 bytes validado para não truncar silenciosamente.
- **Login sem enumeração de usuários**: usuário inexistente e senha errada retornam a mesma resposta, e um hash descartável equaliza o tempo de resposta.
- **Unicidade no banco**: índices únicos em `LOWER(username)` e `LOWER(email)`. A checagem prévia na aplicação só melhora a mensagem de erro; em cadastros concorrentes (inclusive entre réplicas) o banco garante que apenas um vence e os demais recebem 409.
- **Migrações seguras com várias réplicas**: `pg_advisory_lock` serializa o runner, então réplicas subindo ao mesmo tempo aplicam cada migração uma única vez.
- **Privacidade**: `/users*` devolve só `id`, `username`, `createdAt`; o e-mail aparece apenas em `/auth/me` e no cadastro/login do próprio usuário.
- **Observabilidade para o Fluxo 3**: header `X-Served-By` em toda resposta, logs com o nome da réplica e `/health/ready` (verifica o banco) para health check do balanceador.

## Variáveis de ambiente

Ver [`.env.example`](.env.example). Em `NODE_ENV=production` o serviço **recusa iniciar** sem `JWT_SECRET` (ou com o segredo de desenvolvimento). O `JWT_SECRET` deve ser o mesmo no chat-service.

## Limitações conhecidas

- Sem revogação de tokens/logout no servidor (token vale até expirar; padrão 1 h).
- Sem rate limiting de login (um limite por réplica seria inconsistente; o ideal é aplicá-lo no balanceador, Fluxo 3).
- Sem refresh token nem recuperação de senha (fora do escopo do enunciado).
