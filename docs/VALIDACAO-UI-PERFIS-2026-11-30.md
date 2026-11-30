# Validação — fotos de perfil em conversas

## Alteração

A foto de perfil de outro usuário agora é reutilizada em todos os pontos relevantes da interface:

- aba **Contatos**;
- aba **Conversas**;
- cabeçalho da conversa 1:1;
- mensagens recebidas dentro da conversa;
- visualização ampliada da foto.

## Comportamento

Os avatares usam `avatarUrl` fornecido pelo auth-service. O frontend mantém um diretório local dos usuários autenticados para associar os perfis aos membros das conversas sem duplicar a imagem no chat-service.

Ao clicar em uma foto que possui avatar, o usuário abre um visualizador modal. O clique é interrompido para não abrir/trocar a conversa acidentalmente.

## Atualização distribuída

Quando um usuário troca ou remove a foto, o auth-service publica um evento `auth:user-events`. Os chat-services propagam `profile_updated` para os clientes WebSocket conectados. O frontend atualiza contatos, membros das conversas e avatares já renderizados.

## Testes adicionados

A suíte `frontend/tests/app.test.js` agora cobre:

1. foto aparecendo na lista de conversas, no cabeçalho e nas mensagens;
2. abertura do visualizador ampliado sem abrir a conversa;
3. atualização da foto de outro usuário via `profile_updated`.

## Validação executada neste ambiente

- `node --check frontend/public/app.js` — OK
- `node --check auth-service/src/services/userService.js` — OK
- `node --check chat-service/src/server.js` — OK
- suítes Jest — não executadas neste ambiente porque os `node_modules` não estão instalados.
