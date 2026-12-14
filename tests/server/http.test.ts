import { once } from 'node:events';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPoksinServer } from '../../src/server/http.js';
import type { roomView } from '../../src/server/room.js';
import { INACTIVITY_MILLISECONDS, RoomStore } from '../../src/server/store.js';

type View = ReturnType<typeof roomView>;
type Options = Parameters<typeof createPoksinServer>[0];
const apps: Array<ReturnType<typeof createPoksinServer>> = [];
const directories: string[] = [];

async function fixtureDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'poksin-server-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function start(options: Partial<Options> = {}) {
  const app = createPoksinServer({ databasePath: ':memory:', ...options });
  apps.push(app);
  const listening = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await listening;
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, cookie?: string) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: url,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const read = (path: string, cookie?: string) =>
    fetch(`${url}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  return { app, url, post, read };
}

async function view(response: Response, status = 200): Promise<View> {
  expect(response.status).toBe(status);
  return response.json() as Promise<View>;
}

function cookie(response: Response) {
  const value = response.headers.get('set-cookie')?.split(';')[0];
  if (!value) throw new Error('Réponse sans cookie de salle.');
  return value;
}

async function stream(url: string, seat: string) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const response = await fetch(url, { headers: { Cookie: seat }, signal: controller.signal });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  if (!response.body) throw new Error('Réponse SSE sans flux.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function next(): Promise<View> {
    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary === -1) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('Le flux SSE s’est fermé prématurément.');
        buffer += decoder.decode(chunk.value, { stream: true });
        continue;
      }
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (event.startsWith('event: room\ndata: ')) return JSON.parse(event.slice(18)) as View;
    }
  }
  async function until(matches: (state: View) => boolean) {
    const timeout = new Error('État SSE non reçu à temps.');
    const timer = setTimeout(() => controller.abort(timeout), 2500);
    try {
      for (;;) {
        const state = await next();
        if (matches(state)) return state;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { next, until, abort };
}

describe('Serveur Poksin', () => {
  it('distingue disponibilité de la page, de la base et vitalité', async () => {
    const clientDirectory = await fixtureDirectory();
    const { read } = await start({ clientDirectory });
    expect((await read('/healthz')).status).toBe(200);
    expect((await read('/readyz')).status).toBe(503);
    await writeFile(join(clientDirectory, 'index.html'), '<title>Poksin</title>');
    expect((await read('/readyz')).status).toBe(200);
  });

  it('expire une présence orpheline sans perdre celle du nouveau serveur', async () => {
    const file = join(await fixtureDirectory(), 'presences.sqlite');
    const old = new RoomStore(file);
    old.register('table', 'parti', 1000);
    old.register('table', 'revenu', 1000);
    old.close();
    const next = new RoomStore(file);
    try {
      const local = new Map([['table', new Set(['revenu'])]]);
      expect(next.renew(local, 15000).size).toBe(0);
      expect(next.online('table', 15000)).toEqual(new Set(['parti', 'revenu']));
      expect(next.renew(local, 26001)).toEqual(new Set(['table']));
      expect(next.online('table', 26001)).toEqual(new Set(['revenu']));
      expect(next.renew(local, 32000).size).toBe(0);
      next.unregister('table', 'revenu');
      expect(next.online('table', 32000).size).toBe(0);
    } finally {
      next.close();
    }
  });

  it('garde les votes masqués et synchronise les flux entre deux serveurs compatibles', async () => {
    const databasePath = join(await fixtureDirectory(), 'partage.sqlite');
    const a = await start({ databasePath });
    const made = await a.post('/api/rooms', { name: 'Nora' });
    const host = cookie(made);
    const path = '/api/rooms/' + (await view(made, 201)).id;
    const guest = cookie(await a.post(path + '/join', { name: 'Éli' }));
    const ticket = await view(
      await a.post(path + '/actions', { type: 'add-ticket', title: 'Bascule' }, host),
    );
    const roundId = ticket.round.id;
    await view(await a.post(path + '/actions', { type: 'set-auto-reveal', enabled: true }, host));
    const left = await stream(a.url + path + '/events', host);
    await left.next();
    const b = await start({ databasePath });
    const right = await stream(b.url + path + '/events', guest);
    try {
      const bothOnline = (state: View) =>
        state.participants.length === 2 && state.participants.every((p) => p.online);
      await Promise.all([left.until(bothOnline), right.until(bothOnline)]);
      const customValue = '2,5 jours';
      const vote = { type: 'vote', roundId, customValue };
      expect((await view(await a.post(path + '/actions', vote, host))).round.phase).toBe('voting');
      const privateView = await right.until((state) => state.participants[0].voted);
      expect(privateView.round.myCustomVote).toBeNull();
      expect(privateView.participants[0]).not.toHaveProperty('vote');
      expect(JSON.stringify(privateView)).not.toContain(customValue);
      const own = await left.until((state) => state.round.myCustomVote === customValue);
      expect(own.round.phase).toBe('voting');
      await view(
        await b.post(path + '/actions', { type: 'vote', roundId, cardId: 'card-5' }, guest),
      );
      for (const events of [left, right]) {
        const revealed = await events.until((state) => state.round.phase === 'revealed');
        expect(revealed.participants.map((p) => p.vote)).toEqual([customValue, '8']);
      }

      const reset = await view(await a.post(path + '/actions', { type: 'reset', roundId }, host));
      const nextRound = reset.round.id;
      await right.until((state) => state.round.id === nextRound);
      const one = await view(
        await b.post(
          path + '/actions',
          { type: 'vote', roundId: nextRound, cardId: 'card-3' },
          guest,
        ),
      );
      expect(one.round.phase).toBe('voting');
      const masked = await left.until(
        (state) => state.round.id === nextRound && state.participants[1].voted,
      );
      expect(masked.participants[1]).not.toHaveProperty('vote');
      expect(masked.round.myVote).toBeNull();
      await right.until((state) => state.round.myVote === 'card-3');
      await a.app.close();
      // Un changement de vote pendant la reconnexion ne doit pas entraîner la révélation.
      await view(
        await b.post(
          path + '/actions',
          { type: 'vote', roundId: nextRound, cardId: 'card-5' },
          guest,
        ),
      );
      const interim = await view(await b.read(path, guest));
      expect(interim.round.phase).toBe('voting');
      expect(interim.round.myVote).toBe('card-5');
      expect(bothOnline(interim)).toBe(true);
      const back = await stream(b.url + path + '/events', host);
      try {
        const restored = await back.until(bothOnline);
        expect(restored.me).toEqual(ticket.me);
        expect(restored.participants[1].voted).toBe(true);
        expect(restored.participants[1]).not.toHaveProperty('vote');
        const two = await view(
          await b.post(
            path + '/actions',
            { type: 'vote', roundId: nextRound, cardId: 'card-2' },
            host,
          ),
        );
        expect(two.round.phase).toBe('revealed');
        expect(two.participants[1]?.vote).toBe('8');
      } finally {
        back.abort();
      }
    } finally {
      left.abort();
      right.abort();
    }
  });

  it('adapte les ressources et cookies à l’hôte public configuré après réécriture du proxy', async () => {
    const clientDirectory = await fixtureDirectory();
    await writeFile(
      join(clientDirectory, 'index.html'),
      '<meta name="poksin-base" content="/" data-public-base=""><script src="./assets/app.js"></script><link href="./favicon.png">',
    );
    const { url, post, read } = await start({
      clientDirectory,
      publicUrl: 'https://poker.example.test/poksin/',
    });
    const publicRequest = (path: string, body?: unknown) =>
      new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>(
        (resolve, reject) => {
          const request = httpRequest(
            `${url}${path}`,
            {
              method: body === undefined ? 'GET' : 'POST',
              headers: {
                Host: 'poker.example.test',
                Origin: 'https://poker.example.test',
                'Content-Type': 'application/json',
              },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('end', () =>
                resolve({
                  status: response.statusCode!,
                  headers: response.headers,
                  body: Buffer.concat(chunks).toString('utf8'),
                }),
              );
              response.on('error', reject);
            },
          );
          request.on('error', reject);
          request.end(body === undefined ? undefined : JSON.stringify(body));
        },
      );
    const nativeHtml = await read(`/salle/${'0'.repeat(24)}`);
    expect(await nativeHtml.text()).toContain('content="/" data-public-base="/poksin"');
    const html = await publicRequest(`/salle/${'0'.repeat(24)}`);
    expect(html.status).toBe(200);
    expect(html.headers['content-security-policy']).toContain("base-uri 'none'");
    const markup = html.body;
    expect(markup).toContain('content="/poksin/" data-public-base="/poksin"');
    expect(markup).toContain('src="/poksin/assets/app.js"');
    expect(markup).toContain('href="/poksin/favicon.png"');
    const made = await publicRequest('/api/rooms', { name: 'Léa' });
    expect(made.status).toBe(201);
    const room = JSON.parse(made.body) as View;
    expect(made.headers['set-cookie']?.[0]).toContain(`Path=/poksin/api/rooms/${room.id};`);
    const nativeRoom = await post('/api/rooms', { name: 'Nora' });
    expect(nativeRoom.headers.get('set-cookie')).toContain(
      `Path=/api/rooms/${(await view(nativeRoom, 201)).id};`,
    );
    const forged = await fetch(`${url}/`, {
      headers: { 'X-Forwarded-Host': 'poker.example.test', 'X-Forwarded-Prefix': '/elsewhere' },
    });
    expect(await forged.text()).toContain('content="/" data-public-base="/poksin"');
  });

  it.each([
    'ftp://poker.example.test/poksin',
    'https://user:password@poker.example.test/poksin',
    'https://poker.example.test/poksin?x=1',
    'https://poker.example.test/poksin#fragment',
    'https://poker.example.test/a%22b',
  ])('refuse une URL publique impropre %s', (publicUrl) => {
    expect(() => createPoksinServer({ databasePath: ':memory:', publicUrl })).toThrow();
  });

  it('diffuse la présence et masque les votes des autres jusqu’à la révélation', async () => {
    const { url, post, read } = await start();
    const made = await post('/api/rooms', { name: 'Nora' });
    const host = cookie(made);
    const room = await view(made, 201);
    const path = `/api/rooms/${room.id}`;
    expect((await read(path)).status).toBe(401);
    const joined = await post(`${path}/join`, { name: 'Éli', role: 'host' });
    const guest = cookie(joined);
    expect((await view(joined)).me.role).toBe('participant');
    const hostStream = await stream(`${url}${path}/events`, host);
    const guestStream = await stream(`${url}${path}/events`, guest);
    try {
      const solo = await hostStream.next();
      expect(solo.participants.map((person) => person.online)).toEqual([true, false]);
      expect((await hostStream.next()).participants.map((person) => person.online)).toEqual([
        true,
        true,
      ]);
      expect((await guestStream.next()).me.name).toBe('Éli');
      const ticket = await view(
        await post(
          `${path}/actions`,
          { type: 'add-ticket', title: 'Tester le partage de lien' },
          host,
        ),
      );
      const roundId = ticket.round.id;
      await hostStream.next();
      await guestStream.next();
      const action = { type: 'vote', roundId, cardId: 'card-5' };
      expect((await view(await post(`${path}/actions`, action, guest))).round.myVote).toBe(
        'card-5',
      );
      const masked = await hostStream.next();
      expect(masked.participants[1]).toMatchObject({ name: 'Éli', voted: true });
      expect(masked.participants[1]).not.toHaveProperty('vote');
      expect(masked.round.myVote).toBeNull();
      expect((await guestStream.next()).round.myVote).toBe('card-5');
      expect((await post(`${path}/actions`, { type: 'reveal', roundId }, guest)).status).toBe(403);

      const customValue = '2,5 jours';
      await view(await post(`${path}/actions`, { type: 'vote', roundId, customValue }, host));
      expect((await hostStream.next()).round).toMatchObject({
        myVote: null,
        myCustomVote: customValue,
      });
      const guestView = await guestStream.next();
      expect(guestView.participants[0]?.voted).toBe(true);
      expect(guestView.participants[0]).not.toHaveProperty('vote');
      expect(JSON.stringify(guestView)).not.toContain(customValue);
      expect(JSON.stringify(await view(await read(path, guest)))).not.toContain(customValue);

      await view(await post(`${path}/actions`, { type: 'reveal', roundId }, host));
      const revealed = await hostStream.next();
      expect(revealed.round.phase).toBe('revealed');
      expect((await guestStream.next()).participants[0]?.vote).toBe(customValue);
      expect(revealed.participants[1]?.vote).toBe('8');
      expect(revealed.participants[1]).not.toHaveProperty('tokenHash');
      expect((await view(await read(path, guest))).participants[1]?.vote).toBe('8');
      guestStream.abort();
      expect((await hostStream.next()).participants[1]?.online).toBe(false);
    } finally {
      guestStream.abort();
      hostStream.abort();
    }
  });

  it.each([
    { vote: { cardId: 'card-2' }, expected: { myVote: 'card-2', myCustomVote: null } },
    { vote: { customValue: '2,5 jours' }, expected: { myVote: null, myCustomVote: '2,5 jours' } },
  ])('conserve la place et le vote $vote après redémarrage', async ({ vote, expected }) => {
    const databasePath = join(await fixtureDirectory(), 'poksin.sqlite');
    const first = await start({ databasePath });
    const made = await first.post('/api/rooms', { title: 'Architecture', name: 'Léa' });
    const host = cookie(made);
    const room = await view(made, 201);
    const path = `/api/rooms/${room.id}`;
    const free = await view(
      await first.post(`${path}/actions`, { type: 'mode', mode: 'free' }, host),
    );
    await view(
      await first.post(`${path}/actions`, { type: 'vote', roundId: free.round.id, ...vote }, host),
    );
    await first.app.close();

    const second = await start({ databasePath });
    const restored = await view(await second.read(path, host));
    expect(restored.me).toEqual(room.me);
    expect(restored.title).toBe('Architecture');
    expect(restored.mode).toBe('free');
    expect(restored.round).toMatchObject({ id: free.round.id, ...expected, phase: 'voting' });
    const rejoined = await view(await second.post(`${path}/join`, { name: 'Autre nom' }, host));
    expect(rejoined.me).toEqual(room.me);
    expect(rejoined.participants).toHaveLength(1);
  });

  it('conserve le flux de présence quand les descriptions agrandissent les données', async () => {
    const { url, post } = await start();
    const made = await post('/api/rooms', { name: 'Marin' });
    const host = cookie(made);
    const path = `/api/rooms/${(await view(made, 201)).id}`;

    for (let index = 1; index <= 10; index++) {
      await view(
        await post(
          `${path}/actions`,
          {
            type: 'add-ticket',
            title: `Sujet ${index}`,
            description: 'Une description détaillée. '.repeat(73),
          },
          host,
        ),
      );
    }

    const hostStream = await stream(`${url}${path}/events`, host);
    try {
      const initial = await hostStream.next();
      expect(JSON.stringify(initial).length).toBeGreaterThan(16_384);
      expect(initial.tickets).toHaveLength(10);
      await view(
        await post(`${path}/actions`, { type: 'add-ticket', title: 'Sujet supplémentaire' }, host),
      );
      expect((await hostStream.next()).tickets).toHaveLength(11);
    } finally {
      hostStream.abort();
    }
  });

  it('refuse une origine tierce et sert le navigateur avec des en-têtes sûrs', async () => {
    const clientDirectory = await fixtureDirectory();
    await writeFile(join(clientDirectory, 'index.html'), '<h1>Poksin</h1>');
    const { url, post, read } = await start({ clientDirectory, secureCookies: true });
    const made = await post('/api/rooms', { name: 'Léa' });
    const seat = made.headers.get('set-cookie');
    const room = await view(made, 201);
    expect(seat).toContain(`Path=/api/rooms/${room.id}`);
    expect(seat).toContain('HttpOnly; SameSite=Lax; Max-Age=31536000; Secure');
    const forged = await fetch(`${url}/api/rooms/${room.id}/actions`, {
      method: 'POST',
      headers: {
        Origin: 'https://ailleurs.example',
        Cookie: cookie(made),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'mode', mode: 'free' }),
    });
    expect(forged.status).toBe(403);
    const html = await read(`/salle/${room.id}`);
    expect(html.status).toBe(200);
    expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(html.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await html.text()).toBe('<h1>Poksin</h1>');
    expect((await post('/api/rooms', { name: ' ' })).status).toBe(400);
    expect((await post('/api/rooms', { name: 'x'.repeat(17000) })).status).toBe(413);
    expect((await read('/assets/introuvable.css')).status).toBe(404);
  });

  it('fait expirer une salle inactive et ignore les accès anonymes', async () => {
    let current = 1;
    const { post, read } = await start({ now: () => current });
    const made = await post('/api/rooms', { name: 'Marin' });
    const seat = cookie(made);
    const path = `/api/rooms/${(await view(made, 201)).id}`;
    current = INACTIVITY_MILLISECONDS;
    expect((await read(path)).status).toBe(401);
    current += 1;
    expect((await read(path, seat)).status).toBe(404);
  });
});
