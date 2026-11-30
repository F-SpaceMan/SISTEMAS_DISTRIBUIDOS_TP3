# Execução com Docker

## Pré-requisitos

Docker Engine/Desktop com Docker Compose v2 e suporte ao daemon ativo.

## Primeira execução

```bash
bash scripts/setup-wsl.sh --docker
bash scripts/docker.sh config
bash scripts/docker.sh start
```

A aplicação fica em `http://localhost:8080`.

## Operação

```bash
bash scripts/docker.sh status
bash scripts/docker.sh logs nginx
bash scripts/docker.sh logs chat-service-1
bash scripts/docker.sh kill-replica chat-1
bash scripts/docker.sh start-replica chat-1
```

## Validação completa

```bash
bash scripts/demo.sh --docker
```

O teste de carga usa 100 usuários e 20 grupos por padrão. O teste de failover derruba uma réplica, verifica continuidade e restaura a instância.

## Persistência

- `distributed-chat_postgres_data`: bancos `auth` e `chat`;
- `distributed-chat_redis_data`: dados do Redis;
- `distributed-chat_auth_avatars_data`: fotos de perfil.

`docker compose down` preserva os volumes. O comando `bash scripts/docker.sh reset-db` remove especificamente o volume do PostgreSQL para uma apresentação limpa.

## Limite importante

As duas réplicas são **estáticas**. Docker Compose não faz auto-scaling horizontal deste projeto; ele reproduz e isola as réplicas definidas. Para adicionar mais réplicas seria necessário ampliar a topologia de load balancing ou migrar para um orquestrador apropriado.
