# Correção: fotos de perfil em conversas e mensagens

## Sintoma

A foto de outro usuário era exibida na aba **Contatos**, mas podia faltar na lista de **Conversas**, no cabeçalho da conversa e ao lado das mensagens recebidas.

## Causa

O navegador carrega duas fontes independentes em paralelo:

- `GET /users`: vem do `auth-service` e contém `avatarUrl` e `avatarUpdatedAt`;
- `GET /conversations`: vem do `chat-service` e contém os snapshots dos participantes (`id`, `username`, `role`), sem dados de perfil/foto.

A implementação já fazia a hidratação dos participantes usando o diretório de usuários, mas só quando `GET /users` terminava. Se `/users` terminasse primeiro, a sincronização acontecia antes de `GET /conversations` preencher a lista. A resposta posterior de `/conversations` substituía os objetos hidratados pelos snapshots sem `avatarUrl`. A aba Contatos continuava mostrando a foto porque renderiza diretamente os objetos retornados por `/users`.

Havia ainda um segundo caso: se o usuário abrisse uma conversa antes de `/users` terminar, as mensagens eram renderizadas sem foto e não eram redesenhadas quando o diretório chegava.

## Correção implementada

1. `loadConversations()` agora hidrata os participantes sempre que a resposta chega. A ordem de conclusão entre `/users` e `/conversations` deixa de importar.
2. `conversationOtherMember()` combina o snapshot do chat com o perfil mais recente de `usersById`, de modo que lista e cabeçalho consultem a mesma fonte de avatar.
3. O histórico atualmente aberto é mantido em `state.messageHistory` e redesenhado quando o diretório de perfis termina de carregar. Isso também cobre a abertura antecipada da conversa.
4. A atualização visual preserva a posição de leitura quando o usuário não está no fim do histórico.
5. A referência `app.js` ganhou uma query string de versão no HTML para evitar que o navegador reutilize o JavaScript anterior em cache.

## Comportamento esperado

- **Contatos:** foto visível; clique abre a visualização ampliada.
- **Lista de conversas:** foto da outra pessoa visível; clique na foto amplia sem abrir a conversa; clique no restante da linha abre a conversa.
- **Cabeçalho da conversa:** foto visível e ampliável.
- **Mensagens recebidas:** foto do remetente visível ao lado da mensagem e ampliável.
- **Troca/remoção de foto:** evento `profile_updated` atualiza os elementos existentes e a próxima renderização usa o novo perfil.

Grupos continuam usando o avatar visual próprio (`#`), sem substituir a identidade do grupo pela foto de um participante.

## Testes adicionados/ajustados

A suíte `frontend/tests/app.test.js` cobre:

- uma mesma foto na lista, no cabeçalho e em mensagens recebidas;
- a condição de corrida em que `/conversations` responde antes de `/users`;
- a chegada tardia do diretório depois de a conversa e o histórico terem sido abertos;
- ampliação da foto sem propagação do clique para a linha da conversa;
- atualização em tempo real por `profile_updated`.

## Aplicar a correção em WSL + Docker

A imagem do frontend precisa ser reconstruída. No diretório do projeto:

```bash
bash scripts/docker.sh config
bash scripts/docker.sh start
```

O comando `start` já executa `docker compose up -d --build`. Depois, faça uma recarga forçada no navegador (`Ctrl + Shift + R`) para buscar o `index.html` e o `app.js` atualizados.

Para confirmar que o JavaScript novo foi servido, abra DevTools → Network e confira que `app.js?v=avatar-sync-20261130-2` foi carregado. A API `/users?limit=100&offset=0` precisa responder com o campo `avatarUrl` para os usuários que têm foto.

## Validação realizada neste pacote

- `node --check frontend/public/app.js`: passou.
- `node --check frontend/tests/app.test.js`: passou.
- A suíte Jest/jsdom não foi executada neste ambiente: a instalação das dependências não pôde ser concluída por indisponibilidade do registry npm. Os testes estão incluídos para execução no WSL com `npm --prefix frontend ci && npm --prefix frontend test -- --runInBand`.
