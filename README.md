Chat Distribuído — SD / CEFET-MG 2026/1

Plataforma de chat em tempo real com microsserviços (auth + chat), WebSocket, PostgreSQL, Redis Pub/Sub, réplicas e balanceamento com Nginx.
Arquitetura detalhada: [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md) · Presença/estado pessoal: [`docs/PRESENCA-E-ESTADO-PESSOAL.md`](docs/PRESENCA-E-ESTADO-PESSOAL.md) · CRUD/perfil: [`docs/CRUD-USUARIO-E-PERFIL.md`](docs/CRUD-USUARIO-E-PERFIL.md) · API: [`docs/api-chat.md`](docs/api-chat.md) · Correções: [`docs/CORRECOES.md`](docs/CORRECOES.md)

## Demonstração rápida (WSL2 / Ubuntu) — 3 comandos

```bash
cd ~/distributed-chat                 # de preferência no disco do Linux (~), não em /mnt/c
bash scripts/setup-wsl.sh             # 1x: instala Node 20, PostgreSQL, Redis, Nginx; cria bancos, .env e dependências
bash scripts/native.sh start          # sobe 2x auth + 2x chat + Nginx  ->  http://localhost:8080
```

Abra **http://localhost:8080** em duas abas (ou uma anônima), cadastre 2 usuários e converse. O cabeçalho mostra **Online** ou **Visto por último**; em **Contatos** você pode iniciar 1:1, selecionar vários usuários para 1:N e criar grupos. No avatar do canto superior esquerdo, **Meu perfil** permite alterar usuário/e-mail/senha, enviar/remover foto e excluir a própria conta. Na conversa, a **lixeira** permite apagar para mim e a ação de limpar mantém o histórico dos demais. Para a banca:

```bash
bash scripts/demo.sh                  # roda TUDO em sequência: unitários, integração, front-end, carga 100/20 (2x1 réplicas), failover
bash scripts/native.sh status         # estado das réplicas
bash scripts/native.sh logs nginx     # access log com upstream= (mostra a réplica que atendeu cada requisição)
bash scripts/native.sh kill-replica chat-1    # derruba uma réplica AO VIVO (a UI reconecta sozinha)
bash scripts/native.sh start-replica chat-1   # ela volta
bash scripts/native.sh reset-db       # zera os dados antes de apresentar
bash scripts/native.sh stop
```

Com Docker (ambiente reproduzível):

```bash
bash scripts/setup-wsl.sh --docker   # prepara .env e dependências locais dos testes
bash scripts/docker.sh config        # valida o Compose
bash scripts/docker.sh start        # sobe toda a infraestrutura
bash scripts/docker.sh status       # mostra as réplicas
```

Comandos úteis durante a demonstração: `bash scripts/docker.sh kill-replica chat-1`, `bash scripts/docker.sh start-replica chat-1`, `bash scripts/docker.sh logs nginx` e `bash scripts/docker.sh reset-db`.
Para executar a mesma bateria automática no Docker: `bash scripts/demo.sh --docker`.

## Perfil e ciclo de vida do usuário

O auth-service agora cobre CRUD do próprio usuário: leitura, edição protegida pela senha atual, troca de senha com novo JWT, exclusão protegida e foto de perfil. O Redis distribui `user_updated`/`user_deleted` para as réplicas do chat-service; a exclusão revoga tokens antigos via `auth:deleted-users`, encerra presença/sockets e limpa o estado de chat. Detalhes: [`docs/CRUD-USUARIO-E-PERFIL.md`](docs/CRUD-USUARIO-E-PERFIL.md).

## Testes

| Comando | O que roda |
|---|---|
| `npm test` | Unitários + integração em memória: auth-service, chat-service, front-end (sem precisar de banco/Redis). |
| `npm --prefix chat-service run test:unit` | Só os unitários do chat-service. |
| `npm run test:integration` | Auth → JWT → WebSocket entre réplicas distintas → grupo → histórico (ambiente no ar). |
| `npm run test:frontend` | UI real em jsdom contra o ambiente no ar. |
| `npm run test:load` | 100 usuários / 20 grupos (`USERS`, `GROUPS`, `MSGS`, `LABEL` ajustáveis); grava `load-test/results/<LABEL>.json`. |
| `npm run test:failover` | Derruba uma réplica, valida continuidade, restaura (nativo ou Docker, detecta sozinho). |

## Estrutura

```
auth-service/      cadastro, login, JWT, CRUD de usuários, perfil/fotos (+ tests/)
chat-service/      mensagens, grupos, WebSocket, Pub/Sub, presença, eventos de ciclo de vida (+ tests/)
frontend/          interface (public/) e testes unitários (tests/)
infrastructure/    nginx (docker e nativo), init do postgres
load-test/         integração, front-end, carga, failover
scripts/           setup-wsl.sh · native.sh · docker.sh · demo.sh
docs/              ARQUITETURA.md · CORRECOES.md · api-auth.md
docker-compose.yml · Dockerfiles e stack reproduzível com containers
```

## Portas (modo nativo)

Nginx `8080` · auth `3001/3002` · chat `3011/3012` · PostgreSQL `5432` · Redis `6379`.


## Fotos de perfil nas conversas

A correção da sincronização dos avatares entre contatos, conversas, cabeçalho e mensagens está documentada em [`docs/CORRECAO-AVATAR-CONVERSAS.md`](docs/CORRECAO-AVATAR-CONVERSAS.md).


## Imagens da Arquitetura do Sistema

![Arquitetura Geral](./01-arquitetura-geral.png)
![Funções e Fluxos](./02-funcoes-e-fluxos.png)
![Topologia Docker](./03-topologia-docker.png)
![Linguagens e Frameworks](./04-linguagens-frameworks.png)
![Presença e Ciclo de Vida](./05-perfil-presenca-ciclo-vida.png)
![Testes](./06-testes-robustez.png)
![Failover](./07-failover-detalhado.png)
![Reprodução Operação](./08-reproducao-operacao.png)
![Hidratação](./09-hidratacao-assincrona-avatares.png)
