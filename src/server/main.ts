import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareSharedAssets } from './assets.js';
import { createPoksinServer } from './http.js';
import { ssoOptions } from './sso.js';

const database = process.env.POKSIN_DB || 'data/poksin.sqlite';
const port = Number(process.env.PORT ?? '3000');
const host = process.env.HOST || '127.0.0.1';

if (!Number.isInteger(port) || port < 1 || port > 65_535)
  throw new Error('Variable PORT invalide.');

const assetCache = process.env.POKSIN_ASSET_CACHE;
const clientDirectory = fileURLToPath(new URL('../client/', import.meta.url));
if (assetCache) await prepareSharedAssets(clientDirectory, assetCache);

const app = createPoksinServer({
  sso: ssoOptions(process.env),
  clientDirectory,
  assetCache,
  databasePath: database === ':memory:' ? database : resolve(database),
  secureCookies: process.env.POKSIN_SECURE_COOKIES === '1',
  publicUrl: process.env.POKSIN_PUBLIC_URL,
});

app.server.on('error', (error: Error) => {
  console.error('Impossible de démarrer Poksin', error);
  shutdown(1);
});
app.server.listen(port, host, () => {
  console.log(`Poksin écoute sur ${host}:${port}`);
});

function shutdown(exitCode: number) {
  process.exitCode = exitCode;
  void app.close().catch((error) => {
    console.error('Impossible de terminer proprement Poksin', error);
    process.exitCode = 1;
  });
}

process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));
