# Validação — UI estilo Telegram (2026-11-30)

## Alterações

- Tema claro como padrão.
- Toggle claro/escuro persistido em `localStorage` (`chat_theme`).
- Botão de apagar conversa alterado para ícone de lixeira.
- Botão `+` da lista de conversas agora abre a aba **Contatos**.
- Aba **Contatos** possui ação **Selecionar**.
- Modo de seleção apresenta checkbox real em cada usuário.
- Seleções são destacadas em azul e exibem contagem.
- O botão com megafone (`📣`) fica habilitado somente com ao menos um contato selecionado.
- Modal de nova mensagem 1:N mostra os destinatários selecionados e envia por `POST /messages` com `recipients`.
- O backend não precisou ser alterado nesta etapa: a API existente já aceita `recipients` e cria/reutiliza conversas 1:1 para cada destinatário.

## Validações estáticas

- `node --check frontend/public/app.js` — OK.
- `node --check frontend/tests/app.test.js` — OK.
- Todos os IDs referenciados pelo helper `$()` no `app.js` existem no `index.html` — OK.
- Nenhum ID duplicado no `index.html` — OK.
- Testes frontend atualizados para cobrir tema, seleção e envio 1:N — OK (código validado; execução Jest depende das dependências NPM).

## Limitação de execução

A suíte Jest completa não foi executada neste ambiente porque `node_modules` não está presente e o registry NPM não estava disponível para instalar as dependências (`ENOTCACHED` em modo offline).

## Atualização — seleção compartilhada para criação de grupos

O fluxo de criação de grupos agora reutiliza o mesmo seletor visual da aba Contatos usado para mensagens 1:N:

1. `Novo grupo` leva à aba `Contatos`.
2. O modo `Selecionar` é ativado automaticamente.
3. Cada contato recebe checkbox circular e destaque azul ao ser selecionado.
4. A barra inferior mostra a quantidade selecionada.
5. O botão de ação muda para `👥` e abre apenas a etapa de definição do nome do grupo.
6. A API `/groups` recebe os usuários selecionados.

O seletor antigo dentro do modal de criação foi removido. O seletor utilizado para adicionar membros a um grupo existente continua separado, pois essa operação ocorre dentro do gerenciamento do grupo.
