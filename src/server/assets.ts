import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
} from 'node:fs/promises';
import { join } from 'node:path';

const hashedAsset = /^[\w][\w.-]*-[\w-]{8}\.(?:js|css|woff2|png|svg|ico)$/;
const versionsToKeep = 3;

async function versions(cache: string) {
  const entries = await readdir(cache, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && /^vite-[a-f0-9]{64}$/.test(entry.name))
    .map((entry) => join(cache, entry.name));
}

export async function prepareSharedAssets(clientDirectory: string, cacheDirectory: string) {
  const source = join(clientDirectory, 'assets');
  const names = (await readdir(source, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && hashedAsset.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (!names.length) return;

  await mkdir(cacheDirectory, { recursive: true });
  const hash = createHash('sha256').update(names.join('\n')).digest('hex');
  const current = join(cacheDirectory, `vite-${hash}`);
  const previous = await versions(cacheDirectory);
  if (!previous.includes(current)) {
    // Le renommage ne rend la version visible qu'une fois tous ses fichiers copiés.
    const staging = await mkdtemp(join(cacheDirectory, '.pending-'));
    try {
      for (const name of names) await copyFile(join(source, name), join(staging, name));
      await rename(staging, current);
    } catch (error) {
      await rm(staging, { force: true, recursive: true });
      // Deux pods de même version peuvent démarrer en même temps.
      if (!(await versions(cacheDirectory)).includes(current)) throw error;
    }
  }

  // Garder les dernières versions distinctes, même après un long intervalle sans livraison.
  const now = new Date();
  await utimes(current, now, now);
  const others = await Promise.all(
    previous
      .filter((path) => path !== current)
      .map(async (path) => ({
        path,
        modified: (await stat(path)).mtimeMs,
      })),
  );
  others.sort((a, b) => b.modified - a.modified);
  for (const { path } of others.slice(versionsToKeep - 1)) {
    await rm(path, { recursive: true, force: true });
  }
}

export async function readAsset(clientDirectory: string, file: string, cacheDirectory?: string) {
  const name = /^assets\/([\w][\w.-]*)$/.exec(file)?.[1];
  if (!name) throw Object.assign(new Error('Ressource introuvable.'), { code: 'ENOENT' });
  try {
    return await readFile(join(clientDirectory, file));
  } catch (error) {
    if (
      !cacheDirectory ||
      !hashedAsset.test(name) ||
      (error as NodeJS.ErrnoException).code !== 'ENOENT'
    ) {
      throw error;
    }
    for (const directory of await versions(cacheDirectory)) {
      try {
        return await readFile(join(directory, name));
      } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing;
      }
    }
    throw error;
  }
}
