import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const host = '127.0.0.1';

async function listen(server: Server) {
  server.listen(0, host);
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

type Fault = 'denied' | 'nonce' | 'signature' | 'expired' | 'audience';

export async function startProvider() {
  // Le fournisseur doit connaître l’URL de retour avant le lancement de Poksin.
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  const baseUrl = `http://${host}:${port}`;
  const callback = baseUrl + '/api/auth/callback';
  const clientId = 'poksin-test';
  const clientSecret = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'local', alg: 'RS256', use: 'sig' };
  const profile = { sub: randomUUID(), givenName: 'Léa', fault: undefined as Fault | undefined };
  const codes = new Map<string, { challenge: string; nonce: string }>();
  let exchanges = 0;
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');

  function idToken(nonce: string) {
    const now = Math.floor(Date.now() / 1000);
    const data =
      encode({ alg: key.alg, kid: key.kid, typ: 'JWT' }) +
      '.' +
      encode({
        iss: issuer,
        aud: profile.fault === 'audience' ? 'another-client' : clientId,
        sub: profile.sub,
        given_name: profile.givenName,
        name: 'Nom complet',
        iat: now,
        exp: profile.fault === 'expired' ? now - 3600 : now + 300,
        nonce: profile.fault === 'nonce' ? randomUUID() : nonce,
      });
    const signature = sign('RSA-SHA256', Buffer.from(data), privateKey);
    if (profile.fault === 'signature') signature[0] ^= 1;
    return data + '.' + signature.toString('base64url');
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', issuer);
    const params = url.searchParams;
    function json(value: unknown, status = 200) {
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(value));
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys',
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/keys') return json({ keys: [key] });
    if (url.pathname === '/authorize') {
      const state = params.get('state');
      const nonce = params.get('nonce');
      const challenge = params.get('code_challenge');
      if (
        !state ||
        !nonce ||
        !challenge ||
        params.get('code_challenge_method') !== 'S256' ||
        params.get('response_type') !== 'code' ||
        params.get('client_id') !== clientId ||
        params.get('redirect_uri') !== callback ||
        !params.get('scope')?.split(' ').includes('openid')
      )
        return json({ error: 'invalid_request' }, 400);
      const target = new URL(callback);
      target.searchParams.set('state', state);
      if (profile.fault === 'denied') {
        target.searchParams.set('error', 'access_denied');
      } else {
        const code = randomUUID();
        codes.set(code, { challenge, nonce });
        target.searchParams.set('code', code);
      }
      response.writeHead(302, { Location: target.href });
      return response.end();
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      exchanges++;
      let body = '';
      for await (const chunk of request) body += chunk;
      const form = new URLSearchParams(body);
      const code = form.get('code') ?? '';
      const grant = codes.get(code);
      codes.delete(code);
      const verifier = form.get('code_verifier') ?? '';
      if (
        !grant ||
        !verifier ||
        form.get('client_id') !== clientId ||
        form.get('client_secret') !== clientSecret ||
        form.get('grant_type') !== 'authorization_code' ||
        form.get('redirect_uri') !== callback ||
        createHash('sha256').update(verifier).digest('base64url') !== grant.challenge
      )
        return json({ error: 'invalid_grant' }, 400);
      return json({
        token_type: 'Bearer',
        access_token: randomUUID(),
        id_token: idToken(grant.nonce),
      });
    }
    json({ error: 'not_found' }, 404);
  });
  const issuer = `http://${host}:${await listen(server)}`;
  return {
    sso: { issuer, clientId, clientSecret, baseUrl },
    port,
    profile,
    get exchanges() {
      return exchanges;
    },
    close: () => close(server),
  };
}
