# Validação — CRUD de usuário e foto de perfil

Data: 30/11/2026

## Verificações executadas

- `node --check` em todos os JavaScript de `auth-service`, `chat-service`, `frontend` e testes: OK.
- JSON de `package.json` e `package-lock.json` do auth-service: OK.
- `npm ci --dry-run --ignore-scripts --offline` no auth-service: OK; o lockfile contém `ioredis` e dependências necessárias.
- `bash -n` em `scripts/native.sh`, `scripts/setup-wsl.sh` e `scripts/demo.sh`: OK.
- YAML do `docker-compose.yml`: OK.
- Verificação estática de IDs do frontend: 82 IDs no HTML, 79 referências usadas pelo JS, 0 referências inexistentes.
- Smoke test de `avatarStorage`: grava, valida magic bytes e remove JPEG: OK.
- Smoke test do `userService`: atualização produz novo JWT e evento `user_updated`; exclusão marca `auth:deleted-users` e publica `user_deleted`: OK.

## Testes que não foram executados neste ambiente

A suíte Jest completa não foi executada porque o cache local não contém os tarballs necessários para materializar todas as dependências. Um `npm ci --offline` falhou em `@ioredis/commands`, embora o `npm ci --dry-run --offline` tenha confirmado que o lockfile é consistente.

Portanto, a suíte completa deve ser executada no WSL do usuário, onde o `setup-wsl.sh` fará a instalação normal:

```bash
npm --prefix auth-service ci
npm --prefix chat-service ci
npm --prefix frontend ci
npm test
```

## Funcionalidades cobertas pelos testes adicionados

### Auth-service
- schema de edição do próprio usuário;
- senha atual obrigatória;
- conflito de username/e-mail;
- novo JWT depois da edição;
- upload/remoção de avatar;
- validação de MIME real e tamanho;
- exclusão de conta;
- revogação distribuída e eventos de ciclo de vida.

### Chat-service
- rejeição de tokens pertencentes a contas excluídas;
- consumo de `user_deleted`;
- remoção de presença/sockets;
- atualização dos snapshots de username via `user_updated`.

### Front-end
- abertura do perfil;
- edição de username;
- confirmação de exclusão;
- renderização de foto em avatar de usuário.

## Decisão arquitetural

A foto de perfil usa armazenamento compartilhado no mesmo host para que `auth-1` e `auth-2` consigam servir a mesma imagem. No Docker isso é feito pelo volume nomeado `auth_avatars_data`; no modo nativo, por `auth-service/data/avatars`. Em uma implantação multi-host, esse ponto deve ser substituído por object storage ou volume distribuído.
