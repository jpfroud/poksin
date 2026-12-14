import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { SESSION_SECONDS } from '../../src/server/auth-store.js';
import { createPoksinServer } from '../../src/server/http.js';
import { ssoOptions } from '../../src/server/sso.js';
import { startProvider } from './oidc-provider.js';

async function setup(databasePath = ':memory:', autoLogin = false) {
  const provider = await startProvider();
  onTestFinished(() => provider.close());
  const { sso, port, profile } = provider;
  let timestamp = Date.now();
  const advance = (seconds: number) => {
    timestamp += seconds * 1000;
  };
  async function start() {
    const app = createPoksinServer({
      databasePath,
      sso: { ...sso, autoLogin },
      now: () => timestamp,
    });
    onTestFinished(() => app.close());
    app.server.listen(port, '127.0.0.1');
    await once(app.server, 'listening');
    return app;
  }
  let app = await start();
  async function restart() {
    await app.close();
    app = await start();
  }

  function browser(existing?: Map<string, string>) {
    const cookies = new Map(existing);
    async function request(path: string, options: RequestInit = {}) {
      const url = new URL(path, sso.baseUrl);
      expect(url.origin).toBe(sso.baseUrl);
      const headers = new Headers(options.headers);
      // La reprise doit ouvrir une nouvelle connexion sur le même port après l’arrêt.
      if (databasePath !== ':memory:') headers.set('Connection', 'close');
      headers.set('Cookie', [...cookies.values()].join('; '));
      const response = await fetch(url, { ...options, headers, redirect: 'manual' });
      for (const value of response.headers.getSetCookie()) {
        const pair = value.split(';')[0];
        const name = pair.split('=')[0];
        if (pair === name + '=' || /Max-Age=0\b/i.test(value)) cookies.delete(name);
        else cookies.set(name, pair);
      }
      return response;
    }
    const post = (path: string, body: unknown, auth?: string) =>
      request(path, {
        method: 'POST',
        headers: {
          Origin: sso.baseUrl,
          'Content-Type': 'application/json',
          ...(auth && { 'X-Poksin-Auth': auth }),
        },
        body: JSON.stringify(body),
      });
    async function authorize(room?: string) {
      const start = await request('/api/auth/login' + (room ? '?room=' + room : ''));
      const redirect = new URL(start.headers.get('location') ?? '', sso.baseUrl);
      expect(redirect.origin).toBe(sso.issuer);
      expect(redirect.searchParams.has('client_secret')).toBe(false);
      const authorization = await fetch(redirect, { redirect: 'manual' });
      expect(authorization.status).toBe(302);
      return new URL(authorization.headers.get('location')!);
    }
    async function login(room?: string) {
      const callback = await authorize(room);
      const response = await request(callback.href);
      expect(response.status).toBe(303);
      const target = new URL(response.headers.get('location')!, sso.baseUrl);
      expect(target.href).toBe(sso.baseUrl + (room ? '/salle/' + room : '/'));
      const cookie = response.headers.getSetCookie().find((v) => v.startsWith('poksin_session='));
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
    }
    const session = async () => (await request('/api/auth/session')).json();
    return { request, post, authorize, login, session, cookies };
  }
  return { browser, profile, provider, advance, restart };
}

it('laisse le SSO désactivé par défaut et refuse une configuration partielle', () => {
  expect(ssoOptions({})).toBeUndefined();
  expect(() => ssoOptions({ POKSIN_OIDC_CLIENT_ID: 'test' })).toThrow(/incomplète/);
  const env = {
    POKSIN_OIDC_ISSUER: 'https://id.example.org',
    POKSIN_OIDC_CLIENT_ID: 'test',
    POKSIN_OIDC_CLIENT_SECRET: randomUUID(),
    POKSIN_OIDC_BASE_URL: 'https://planning.example.org',
  };
  expect(ssoOptions(env)?.autoLogin).toBe(false);
  expect(ssoOptions({ ...env, POKSIN_OIDC_AUTO_LOGIN: '1' })?.autoLogin).toBe(true);
});

it('suspend la connexion automatique pendant le retour, après un refus et après la déconnexion', async () => {
  const { browser, profile } = await setup(':memory:', true);
  const client = browser();
  expect(await client.session()).toEqual({ name: null, autoLogin: true });
  profile.fault = 'denied';
  const callback = await client.authorize();
  expect(await client.session()).toEqual({ name: null });
  const denied = await client.request(callback.href);
  expect(denied.headers.getSetCookie()).toContainEqual(
    expect.stringMatching(/poksin_sso_pause=.*Max-Age=300; HttpOnly/),
  );
  expect(await client.session()).toEqual({ name: null });
  profile.fault = undefined;
  await client.login();
  expect(await client.session()).toEqual({ name: 'Léa', sessionId: expect.any(String) });
  const logout = await client.post('/api/auth/logout', {});
  expect(logout.headers.getSetCookie()).toContainEqual(
    expect.stringMatching(
      new RegExp('poksin_sso_pause=.*Max-Age=' + SESSION_SECONDS + '; HttpOnly'),
    ),
  );
  expect(await client.session()).toEqual({ name: null });
  expect(await browser().session()).toEqual({ name: null, autoLogin: true });
  await client.login();
  expect(await client.session()).toMatchObject({ name: 'Léa' });
});

it('reprend la transaction de connexion et la session après un changement de serveur', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'poksin-sso-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const { browser, restart } = await setup(join(directory, 'test.sqlite'));
  const client = browser();
  const callback = await client.authorize();
  await restart();
  expect((await client.request(callback.href)).status).toBe(303);
  const session = await client.session();
  expect(session.name).toBe('Léa');
  await restart();
  expect(await client.session()).toEqual(session);
});

it('rattache le siège au sujet SSO, jamais au prénom ni au rôle transmis', async () => {
  const { browser, profile } = await setup();
  const host = browser();
  expect(await host.session()).toEqual({ name: null });
  await host.login();
  const session = await host.session();
  expect(session).toEqual({ name: 'Léa', sessionId: expect.any(String) });
  expect((await host.post('/api/rooms', { name: 'Invité' }, 'guest')).status).toBe(401);
  const created = await host.post('/api/rooms', { name: 'Autre nom' }, session.sessionId);
  expect(created.status).toBe(201);
  const room = await created.json();
  expect(room.me).toMatchObject({ name: 'Léa', role: 'host' });
  expect(JSON.stringify(room)).not.toContain(profile.sub);
  expect(created.headers.getSetCookie().join(';')).not.toContain(`poksin_${room.id}=`);
  const path = '/api/rooms/' + room.id;

  const otherDevice = browser();
  await otherDevice.login(room.id);
  const restored = await (await otherDevice.request(path)).json();
  expect(restored.me).toEqual(room.me);
  expect(restored.participants).toHaveLength(1);

  profile.sub = randomUUID();
  const homonym = browser();
  await homonym.login(room.id);
  expect((await homonym.request(path)).status).toBe(401);
  const joined = await homonym.post(path + '/join', { name: 'Autre nom', role: 'host' });
  expect(joined.status).toBe(200);
  const guest = await joined.json();
  expect(guest.me).toMatchObject({ name: 'Léa', role: 'participant' });
  expect(guest.me.id).not.toBe(room.me.id);
  expect(guest.participants).toHaveLength(2);
  expect(joined.headers.getSetCookie().join(';')).not.toContain(`poksin_${room.id}=`);
  expect((await homonym.post(path + '/actions', { type: 'mode', mode: 'free' })).status).toBe(403);
  expect((await (await host.request(path)).json()).mode).toBe('tickets');
});

it('lie le retour au navigateur initial et ne consomme le code qu’une fois', async () => {
  const { browser, provider } = await setup();
  const client = browser();
  const callback = await client.authorize();
  const previous = browser(client.cookies);
  const other = browser();
  expect((await other.request(callback.href)).headers.get('location')).toContain('?sso=error');
  expect(await other.session()).toEqual({ name: null });
  expect((await client.request(callback.href)).status).toBe(303);
  expect(await client.session()).toMatchObject({ name: 'Léa' });
  const replay = await previous.request(callback.href);
  expect(replay.headers.get('location')).toContain('?sso=error');
  expect(await previous.session()).toEqual({ name: null });
  expect(provider.exchanges).toBe(1);
});

it('isole le siège invité pendant la connexion SSO puis le restitue à la déconnexion', async () => {
  const { browser } = await setup();
  const client = browser();
  const room = await (await client.post('/api/rooms', { name: 'Léa' }, 'guest')).json();
  const path = '/api/rooms/' + room.id;
  await client.login(room.id);
  expect((await client.request(path)).status).toBe(401);
  const joined = await (await client.post(path + '/join', { name: 'Léa' })).json();
  expect(joined.me.id).not.toBe(room.me.id);
  expect(joined.me.role).toBe('participant');
  await client.post('/api/auth/logout', {});
  expect((await (await client.request(path)).json()).me).toEqual(room.me);
});

it('refuse une déconnexion sans origine locale et révoque le cookie côté serveur', async () => {
  const { browser } = await setup();
  const signedIn = browser();
  await signedIn.login();
  const previous = browser(signedIn.cookies);
  const session = await signedIn.session();
  const room = await (await signedIn.post('/api/rooms', { name: 'Léa' })).json();
  const logout = '/api/auth/logout';
  expect((await signedIn.request(logout, { method: 'POST' })).status).toBe(403);
  const foreign = await signedIn.request(logout, {
    method: 'POST',
    headers: { Origin: 'https://other.example' },
  });
  expect(foreign.status).toBe(403);
  expect(await signedIn.session()).toEqual(session);
  const stream = await signedIn.request(`/api/rooms/${room.id}/events`, {
    signal: AbortSignal.timeout(3000),
  });
  expect(stream.headers.get('content-type')).toContain('text/event-stream');
  expect((await signedIn.post(logout, {})).status).toBe(303);
  expect(await stream.text()).toMatch(/event: room[\s\S]*event: signed-out\ndata: \{\}\n\n$/);
  expect(await signedIn.session()).toEqual({ name: null });
  expect((await signedIn.post('/api/rooms', { name: 'Léa' }, session.sessionId)).status).toBe(401);
  expect((await signedIn.request('/api/rooms/' + room.id)).status).toBe(401);
  expect(await previous.session()).toEqual({ name: null });
  expect((await previous.request('/api/rooms/' + room.id)).status).toBe(401);
});

it('expire la session sans effacer le siège SSO', async () => {
  const { browser, advance } = await setup();
  const client = browser();
  await client.login();
  const room = await (await client.post('/api/rooms', { name: 'Léa' })).json();
  advance(SESSION_SECONDS + 1);
  expect(await client.session()).toEqual({ name: null });
  const path = '/api/rooms/' + room.id;
  expect((await client.request(path)).status).toBe(401);
  await client.login(room.id);
  expect((await (await client.request(path)).json()).me).toEqual(room.me);
});

it.each(['denied', 'state', 'nonce', 'signature', 'audience', 'expired'] as const)(
  'refuse un retour OIDC invalide (%s) sans bloquer les invités',
  async (problem) => {
    const { browser, profile } = await setup();
    const client = browser();
    if (problem !== 'state') profile.fault = problem;
    const callback = await client.authorize();
    if (problem === 'state') callback.searchParams.set('state', randomUUID());
    const response = await client.request(callback.href);
    expect(response.headers.get('location')).toContain('?sso=error');
    expect(await client.session()).toEqual({ name: null });
    const created = await client.post('/api/rooms', { name: 'Invité' }, 'guest');
    expect(created.status).toBe(201);
    expect((await created.json()).me.name).toBe('Invité');
  },
);
