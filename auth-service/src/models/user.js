function publicAvatarUrl(user) {
  if (!user.avatarFilename) return null;
  const version = user.avatarUpdatedAt ? new Date(user.avatarUpdatedAt).getTime() : 0;
  return `/users/${user.id}/avatar?v=${version}`;
}

// Perfil público: o que qualquer usuário autenticado pode ver de outro.
function toPublicUser(user) {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt,
    avatarUrl: publicAvatarUrl(user),
    avatarUpdatedAt: user.avatarUpdatedAt || null,
  };
}

// Perfil próprio: inclui e-mail. Nunca inclui passwordHash.
function toPrivateUser(user) {
  return { ...toPublicUser(user), email: user.email };
}

module.exports = { toPublicUser, toPrivateUser, publicAvatarUrl };
