const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');

const MAX_AVATAR_BYTES = 512 * 1024;
const ALLOWED = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
  webp: { mime: 'image/webp', ext: 'webp' },
};

function detectImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return ALLOWED.jpeg;
  if (buffer.length >= 8 && Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).equals(buffer.subarray(0, 8))) return ALLOWED.png;
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return ALLOWED.webp;
  return null;
}

function createAvatarStorage(dir, { maxBytes = MAX_AVATAR_BYTES } = {}) {
  const directory = path.resolve(dir);

  return {
    async ensure() {
      await fs.mkdir(directory, { recursive: true });
    },

    async saveDataUrl(dataUrl, userId) {
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(dataUrl || ''));
      if (!match) {
        const err = new Error('Imagem inválida. Use JPEG, PNG ou WebP.');
        err.code = 'INVALID_AVATAR';
        err.status = 400;
        throw err;
      }

      const buffer = Buffer.from(match[2], 'base64');
      if (!buffer.length || buffer.length > maxBytes) {
        const err = new Error(`A foto deve ter no máximo ${Math.round(maxBytes / 1024)} KB.`);
        err.code = 'AVATAR_TOO_LARGE';
        err.status = 400;
        throw err;
      }

      const detected = detectImage(buffer);
      if (!detected || detected.mime !== match[1]) {
        const err = new Error('O arquivo enviado não corresponde a uma imagem válida.');
        err.code = 'INVALID_AVATAR';
        err.status = 400;
        throw err;
      }

      await this.ensure();
      const filename = `${userId}-${randomUUID()}.${detected.ext}`;
      const filepath = path.join(directory, filename);
      await fs.writeFile(filepath, buffer, { flag: 'wx' });
      return { filename, mimeType: detected.mime, size: buffer.length };
    },

    async remove(filename) {
      if (!filename) return;
      const safe = path.basename(filename);
      if (safe !== filename) return;
      await fs.rm(path.join(directory, safe), { force: true });
    },

    pathFor(filename) {
      if (!filename) return null;
      const safe = path.basename(filename);
      if (safe !== filename) return null;
      return path.join(directory, safe);
    },
  };
}

module.exports = { createAvatarStorage, MAX_AVATAR_BYTES, detectImage };
