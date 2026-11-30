# Presença distribuída e estado pessoal das conversas

Esta revisão acrescenta três comportamentos sem separar o PostgreSQL por réplica:

1. **Status online/offline de usuários**
   - O WebSocket registra cada conexão no Redis.
   - O registro é um `sorted set` por usuário, com expiração renovada por heartbeat.
   - O status continua correto mesmo quando as conexões estão em `chat-1` e `chat-2`.
   - O endpoint é `GET /presence/users/:userId/status`.

2. **Apagar conversa somente para mim**
   - Não remove `messages` nem `conversations`.
   - Registra `hidden_at` em `conversation_user_state` para aquele usuário.
   - A conversa some da lista daquele usuário.
   - Uma nova mensagem faz a conversa reaparecer.

3. **Limpar histórico somente para mim**
   - Não remove mensagens do banco.
   - Registra `cleared_at` em `conversation_user_state`.
   - O histórico daquele usuário passa a retornar somente mensagens posteriores ao instante da limpeza.

## Modelo

```text
PostgreSQL
  conversations
      |
      +-- conversation_members
      |
      +-- messages
      |
      +-- conversation_user_state
            +-- hidden_at
            +-- cleared_at

Redis
  chat:presence:user:<userId>
      +-- connectionId -> expiration timestamp
```

A separação é intencional: PostgreSQL guarda o estado durável; Redis guarda a presença efêmera.

## Endpoints novos

```http
GET    /presence/users/:userId/status
POST   /conversations/:id/clear
DELETE /conversations/:id/me
```

Todos exigem JWT.

## Demonstração sugerida

1. Abra duas sessões como Alice e Bob.
2. Conecte Bob pela réplica `chat-2` e consulte o status dele pela sessão que caiu em `chat-1`.
3. Abra a conversa 1:1 e mostre `Online` no cabeçalho.
4. Em um grupo, use **Limpar conversa para mim**: o histórico de quem limpou desaparece, mas outro membro continua vendo as mensagens.
5. Use **Apagar conversa para mim**: a conversa some da lista daquele usuário; o outro participante continua vendo a conversa.
6. Envie uma nova mensagem: a conversa apagada reaparece para o usuário que a tinha ocultado.

## Testes acrescentados

- `chat-service/tests/unit/presenceService.test.js`
- testes de estado pessoal em `chat-service/tests/unit/chatService.test.js`
- testes SQL em `chat-service/tests/unit/chatRepository.test.js`
- validação de presença em `chat-service/tests/unit/validatorsAndErrors.test.js`
- integração cross-réplica e REST em `chat-service/tests/integration/chat.test.js`
- ciclo de presença no WebSocket em `chat-service/tests/unit/wsServer.test.js`
- testes de UI em `frontend/tests/app.test.js`
