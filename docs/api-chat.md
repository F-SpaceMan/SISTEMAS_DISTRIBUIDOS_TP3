# API do chat — novos endpoints

## GET `/presence/users/:userId/status`

Consulta o estado de presença de qualquer usuário autenticado.

Resposta:

```json
{
  "status": {
    "userId": "...",
    "online": true,
    "lastSeen": "2026-11-30T03:55:21.123Z"
  }
}
```

`lastSeen` pode ser `null` para uma conta que nunca abriu uma conexão WebSocket.

## POST `/conversations/:id/clear`

Marca o histórico da conversa como limpo somente para o usuário autenticado.

Resposta:

```json
{
  "state": {
    "hiddenAt": null,
    "clearedAt": "2026-11-30T03:55:21.123Z"
  }
}
```

As linhas da tabela `messages` não são removidas.

## DELETE `/conversations/:id/me`

Oculta a conversa somente para o usuário autenticado.

Resposta:

```json
{
  "state": {
    "hiddenAt": "2026-11-30T03:55:21.123Z",
    "clearedAt": null
  }
}
```

A conversa pode reaparecer quando chegar uma nova mensagem.
