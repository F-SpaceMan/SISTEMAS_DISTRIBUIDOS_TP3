# Correções aplicadas nesta revisão

## chat-service
| # | Problema | Correção |
|---|---|---|
| 1 | **Conversas 1:1 duplicadas**: duas requisições simultâneas entre o mesmo par (ex.: em réplicas diferentes) criavam duas conversas. | `pg_advisory_xact_lock` sobre o par (ordenado) antes do SELECT/INSERT. Verificado no PostgreSQL real: 30 envios concorrentes → 1 conversa. |
| 2 | **Mensagem para si mesmo** casava com *qualquer* conversa 1:1 do usuário (o JOIN usava o mesmo id nas duas pontas) e gravava na conversa de outra pessoa. | Rejeitada com `400 VALIDATION_ERROR`. |
| 3 | **JSON malformado → HTTP 500** | Tratador de erros devolve `400 INVALID_JSON` (e `413` para corpo grande). |
| 4 | **Autorização**: qualquer membro removia qualquer outro membro de um grupo. | Só admin remove outros; qualquer um pode sair; alvo inexistente → 404. |
| 5 | **WebSocket sem listener de `error`**: um frame acima do limite derrubava o processo inteiro. | Listener por socket + `maxPayload` de 64 KB. |
| 6 | Sockets sem autenticação ficavam abertos para sempre; conexões "meio abertas" nunca eram limpas. | Timeout de autenticação (5 s), heartbeat ping/pong (30 s), máx. 10 conexões por usuário. |
| 7 | **Falha do Redis fazia o envio retornar 500** mesmo com a mensagem já gravada (cliente reenviava → duplicata). | `safePublish`: persiste, tenta publicar, registra o erro e responde sucesso. |
| 8 | Erros internos vazavam texto (ex.: host do banco) pelo WebSocket. | Mensagem genérica para erros 5xx. |
| 9 | `ROLLBACK` que falhava mascarava o erro original. | `safeRollback`. |
| 10 | `GET /conversations` fazia 1 consulta de membros **por conversa** (N+1) — e o front chamava isso a cada mensagem recebida. | Hidratação em lote (`= ANY($1)`) + front atualiza o estado local a partir do evento. |
| 11 | Shutdown ficava preso (WebSockets abertos impedem `server.close`) até o *kill* por timeout. | Fecha os sockets com 1001 (front reconecta em outra réplica), encerra em ~30 ms. |
| 12 | Handlers do Pub/Sub e eventos `error` do Redis sem proteção. | try/catch por handler e listeners de erro. |
| 13 | Config aceitava o segredo de desenvolvimento em produção (o auth-service já recusava). | Mesma validação nos dois serviços. |

## front-end
| # | Problema | Correção |
|---|---|---|
| 1 | **XSS armazenado**: nome de grupo, usernames e prévias entravam via `innerHTML`. | Todo o DOM é montado com `textContent`. |
| 2 | Seletor de usuários mostrava só os **100 primeiros** + sem busca. | Paginação completa + campo de filtro. |
| 3 | Reconexão fixa de 2,5 s, em loop infinito mesmo com token inválido; sem ressincronizar após queda. | *Backoff* exponencial; código 4001 encerra a sessão; ao reconectar recarrega conversas e histórico aberto. |
| 4 | Token expirado deixava a UI "morta" (erros não tratados). | 401 em rota autenticada encerra a sessão com aviso. |
| 5 | Erros em modais e envio eram `unhandled rejection` silenciosa; texto era apagado mesmo se o envio falhasse. | Erros exibidos no modal/toast; texto preservado no fallback REST. |
| 6 | Corrida: histórico atrasado de uma conversa sobrescrevia a conversa aberta depois. | Guarda por conversa ativa. |
| 7 | Cada mensagem recebida disparava `GET /conversations` (N+1 no servidor). | Estado local atualizado pelo evento. |
| 8 | **Mobile**: sidebar (42vh) + chat (100vh) estouravam a tela e o campo de envio ficava fora. | Grid com linhas `40% / 1fr` e `100dvh`. |
| 9 | Qualquer membro via "Remover" (o servidor agora recusa). | UI mostra "Remover" só para admin e "Sair do grupo" para o próprio usuário. |

## infraestrutura
- `scripts/` novo: setup completo para WSL, controlador do ambiente nativo (sem Docker) e demo automatizada.
- `load-test/failover-test.sh` agora funciona em modo nativo **e** Docker.

## 2026-11-30 — Contatos e interface aprimorada

- Nova aba **Contatos** com todos os usuários da plataforma (exceto o próprio usuário).
- Busca de contatos no painel lateral.
- Exibição de presença online/offline e último acesso usando o estado distribuído do Redis.
- Clique em um contato abre a conversa existente ou cria uma conversa 1:1 vazia de forma idempotente.
- Novo endpoint `POST /conversations/direct`.
- Reabertura automática de uma conversa 1:1 previamente ocultada para o usuário quando ela é aberta pelos Contatos.
- Interface reorganizada em estilo mensageiro: avatares circulares, conversas compactas, cabeçalho de contato, composer e botões com destaque azul no hover.
- Mantidos os fluxos existentes de grupos, mensagens, limpar/apagar conversa e reconexão WebSocket.
