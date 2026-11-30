const bcrypt = require('bcryptjs');

function createPasswordService({ rounds = 10 } = {}) {
  return {
    hash: (plain) => bcrypt.hash(plain, rounds),
    verify: (plain, hash) => bcrypt.compare(plain, hash),
  };
}

module.exports = { createPasswordService };
