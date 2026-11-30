const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { createAvatarStorage } = require('../../src/services/avatarStorage');

describe('avatarStorage', () => {
  let dir;
  let storage;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-avatar-')); storage = createAvatarStorage(dir, { maxBytes: 1024 }); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  test('salva JPEG válido e devolve metadados', async () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0]);
    const data = `data:image/jpeg;base64,${jpg.toString('base64')}`;
    const out = await storage.saveDataUrl(data, '11111111-1111-4111-8111-111111111111');
    expect(out.mimeType).toBe('image/jpeg');
    expect(out.filename).toMatch(/\.jpg$/);
    await expect(fs.stat(storage.pathFor(out.filename))).resolves.toBeTruthy();
  });

  test('rejeita conteúdo que não corresponde ao MIME declarado', async () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff]);
    const data = `data:image/png;base64,${jpg.toString('base64')}`;
    await expect(storage.saveDataUrl(data, 'u')).rejects.toMatchObject({ code: 'INVALID_AVATAR' });
  });
});
