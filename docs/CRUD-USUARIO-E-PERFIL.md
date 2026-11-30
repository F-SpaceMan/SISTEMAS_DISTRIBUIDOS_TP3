# CRUD de usuário e perfil

## Objetivo

O ciclo de vida do usuário agora cobre criação, leitura, edição, exclusão e foto de perfil, mantendo as duas réplicas do auth-service e as duas réplicas do chat-service coerentes.

## Arquitetura

```text
                         NGINX
                           |
              +------------+------------+
              |                         |
          auth-1                     auth-2
              \                         /
               +-------- PostgreSQL ----+
               |        banco auth      |
               |
               +-------- Avatar storage (compartilhado)
               |
               +-------- Redis auth:user-events
                           |
                    +------+------+
                    |             |
                  chat-1       chat-2
                    |             |
                    +------ Redis chat ------+
                    |  Pub/Sub + Presence    |
                    +-----------+------------+
                                |
                           PostgreSQL
                           banco chat
```

## Edição

`PATCH /users/me` exige `currentPassword`, altera username/e-mail/senha e devolve um novo JWT. O evento `user_updated` propaga o novo username para `conversation_members`, `messages.sender_username` e sockets do próprio usuário.

## Exclusão

1. A API verifica a senha atual.
2. O auth-service adiciona o UUID ao conjunto Redis `auth:deleted-users`.
3. Tokens antigos passam a ser recusados por auth e chat.
4. A linha do usuário é removida do banco auth.
5. O avatar é removido.
6. O evento `user_deleted` é publicado.
7. Cada chat-service remove presença, fecha sockets do usuário e limpa seu estado de chat.
8. Em grupos, mensagens do usuário são preservadas para o histórico, mas o nome do remetente é anonimizado para `Usuário removido`.
9. O usuário é removido dos membros; grupos continuam existindo com os membros restantes.

## Foto

A interface redimensiona/comprime a imagem antes do upload. O servidor valida data URL, MIME real e tamanho. O PostgreSQL guarda somente metadados; o arquivo é compartilhado entre as réplicas do auth-service.

No Docker o volume é `auth_avatars_data`. No modo nativo é `auth-service/data/avatars`.

## Migration

A migration `002_add_profile_data.sql` adiciona apenas os metadados da foto:

- `avatar_filename`
- `avatar_mime`
- `avatar_size`

Ela é transacional e protegida pelo `pg_advisory_lock` do runner. O mesmo arquivo pode ser visto por duas réplicas subindo simultaneamente: uma aplica a migration e registra em `schema_migrations`; a outra espera o lock e depois vê que ela já foi aplicada.
