import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareSharedAssets, readAsset } from '../../src/server/assets.js';

describe('Ressources publiques pendant une mise à jour', () => {
  let root: string;
  let cache: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'poksin-assets-'));
    cache = join(root, 'cache');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function client(hash: string) {
    const directory = join(root, hash);
    await mkdir(join(directory, 'assets'), { recursive: true });
    await writeFile(join(directory, 'assets', `index-${hash}.js`), hash);
    return directory;
  }

  it('sert les deux versions dans les deux sens, sans partager le HTML ni les fichiers annexes', async () => {
    const old = await client('a1b2c3d4');
    const next = await client('Ab-C_d98');
    await writeFile(join(old, 'index.html'), 'Accueil');
    await writeFile(join(old, 'assets', 'licences.txt'), 'Licences');
    await writeFile(join(old, 'assets', 'index-a1b2c3d4.js.map'), 'Source');
    await writeFile(join(old, 'assets', 'configuration.js'), 'Configuration');
    await Promise.all([prepareSharedAssets(old, cache), prepareSharedAssets(old, cache)]);
    const versions = await readdir(cache);
    expect(versions).toHaveLength(1);
    expect(await readdir(join(cache, versions[0]))).toEqual(['index-a1b2c3d4.js']);
    await prepareSharedAssets(next, cache);
    expect(String(await readAsset(old, 'assets/index-Ab-C_d98.js', cache))).toBe('Ab-C_d98');
    expect(String(await readAsset(next, 'assets/index-a1b2c3d4.js', cache))).toBe('a1b2c3d4');
    expect(String(await readAsset(old, 'assets/licences.txt', cache))).toBe('Licences');
    await expect(readAsset(next, 'assets/index-a1b2c3d4.js')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(readAsset(next, 'assets/licences.txt', cache)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(readAsset(old, 'assets/../index.html', cache)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('préserve la version précédente quel que soit son âge et limite le cache à trois versions distinctes', async () => {
    const old = await client('11111111');
    const next = await client('22222222');
    await prepareSharedAssets(old, cache);
    const [previous] = await readdir(cache);
    await utimes(join(cache, previous), 1, 1);
    for (let i = 0; i < 4; i++) await prepareSharedAssets(next, cache);
    expect(String(await readAsset(next, 'assets/index-11111111.js', cache))).toBe('11111111');

    await prepareSharedAssets(await client('33333333'), cache);
    await prepareSharedAssets(await client('44444444'), cache);
    expect(await readdir(cache)).toHaveLength(3);
    await expect(readAsset(next, 'assets/index-11111111.js', cache)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
