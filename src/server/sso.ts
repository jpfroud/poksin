import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as oidc from 'openid-client';
import { SESSION_SECONDS, type AuthStore, type Identity } from './auth-store.js';
import { ClientError } from './errors.js';

export interface SsoOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  autoLogin?: boolean;
}

export function ssoOptions(env: NodeJS.ProcessEnv): SsoOptions | undefined {
  const {
    POKSIN_OIDC_ISSUER: issuer,
    POKSIN_OIDC_CLIENT_ID: clientId,
    POKSIN_OIDC_CLIENT_SECRET: clientSecret,
    POKSIN_OIDC_BASE_URL: baseUrl,
  } = env;
  if (!issuer && !clientId && !clientSecret && !baseUrl) return undefined;
  if (!issuer || !clientId || !clientSecret || !baseUrl) {
    throw new Error('Configuration OpenID Connect incomplète.');
  }
  return { issuer, clientId, clientSecret, baseUrl, autoLogin: env.POKSIN_OIDC_AUTO_LOGIN === '1' };
}

function address(value: string) {
  const url = new URL(value);
  const local =
    url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    (!local && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^(?:\/[\w.-]+)*\/?$/.test(url.pathname)
  ) {
    throw new Error('Adresse OpenID Connect invalide.');
  }
  return url;
}

function hash(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function readCookie(request: IncomingMessage, name: string) {
  const part = request.headers.cookie
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + '='));
  const value = part?.slice(name.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

function displayName(claims: Record<string, unknown>) {
  for (const field of ['given_name', 'name', 'preferred_username']) {
    const name = claims[field];
    if (typeof name !== 'string') continue;
    const clean = name.trim();
    if (clean && !/[\p{Cc}\p{Cf}]/u.test(clean)) return clean.slice(0, 40).trim();
  }
  return 'Participant';
}

const SESSION = 'poksin_session';
const LOGIN = 'poksin_login';
const PAUSE = 'poksin_sso_pause';

export interface Session extends Identity {
  key: string;
  sessionId: string;
}

export class Sso {
  private readonly issuer: URL;
  private readonly base: URL;
  private readonly prefix: string;
  private readonly callback: string;
  private configuration?: Promise<oidc.Configuration>;

  constructor(
    private options: SsoOptions,
    private store: AuthStore,
    private now: () => number,
  ) {
    this.issuer = address(options.issuer);
    this.base = address(options.baseUrl);
    this.prefix = this.base.pathname.replace(/\/$/, '');
    this.callback = this.base.origin + this.prefix + '/api/auth/callback';
  }

  matches(request: IncomingMessage, prefix: string) {
    return request.headers.host?.toLowerCase() === this.base.host && prefix === this.prefix;
  }

  private config() {
    // La découverte reste hors du chemin des invités. Réessayer après une panne du fournisseur.
    return (this.configuration ??= oidc
      .discovery(
        this.issuer,
        this.options.clientId,
        undefined,
        oidc.ClientSecretPost(this.options.clientSecret),
        {
          timeout: 8,
          execute: [
            ...(this.issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : []),
            oidc.enableNonRepudiationChecks,
          ],
        },
      )
      .catch((error: unknown) => {
        this.configuration = undefined;
        throw error;
      }));
  }

  private cookie(name: string, value: string, seconds: number) {
    return `${name}=${value}; Path=${this.prefix}/api/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${this.base.protocol === 'https:' ? '; Secure' : ''}`;
  }

  private sessionKey(token: string) {
    return hash(this.options.issuer, this.options.clientId, this.callback, token);
  }

  read(request: IncomingMessage): Session | undefined {
    const token = readCookie(request, SESSION);
    if (!token) return;
    const key = this.sessionKey(token);
    const identity = this.store.lookup(key, this.now());
    if (identity) return { ...identity, key, sessionId: hash('public', key) };
  }

  active(key: string) {
    return !!this.store.lookup(key, this.now());
  }

  private invalidate(request: IncomingMessage) {
    const token = readCookie(request, SESSION);
    if (token) this.store.revoke(this.sessionKey(token));
  }

  private redirect(response: ServerResponse, location: string) {
    response.writeHead(303, { Location: location });
    response.end();
  }

  private pause(response: ServerResponse, seconds: number) {
    if (this.options.autoLogin) {
      response.appendHeader(
        'Set-Cookie',
        this.cookie(PAUSE, seconds ? randomBytes(32).toString('hex') : '', seconds),
      );
    }
  }

  private failed(response: ServerResponse, destination: string) {
    this.pause(response, 300);
    this.redirect(response, destination + '?sso=error');
  }

  private async login(response: ServerResponse, url: URL) {
    const room = url.searchParams.get('room');
    if (room !== null && !/^[a-f0-9]{24}$/.test(room))
      throw new ClientError(400, 'Invitation invalide.');
    const destination = this.prefix + (room ? '/salle/' + room : '/');
    try {
      const config = await this.config();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const browser = randomBytes(32).toString('hex');
      const target = oidc.buildAuthorizationUrl(config, {
        redirect_uri: this.callback,
        response_type: 'code',
        scope: 'openid profile',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      });
      this.store.start(
        hash(this.callback, browser, state),
        { verifier, nonce, destination },
        this.now(),
      );
      response.setHeader('Set-Cookie', this.cookie(LOGIN, browser, 300));
      this.redirect(response, target.href);
    } catch {
      this.failed(response, destination);
    }
  }

  private async finish(request: IncomingMessage, response: ServerResponse, url: URL) {
    const state = url.searchParams.get('state');
    const browser = readCookie(request, LOGIN);
    const login =
      state && browser
        ? this.store.consume(hash(this.callback, browser, state), this.now())
        : undefined;
    if (!login || !state) return this.redirect(response, this.prefix + '/?sso=error');
    const clear = this.cookie(LOGIN, '', 0);
    response.setHeader('Set-Cookie', clear);
    try {
      const config = await this.config();
      const tokens = await oidc.authorizationCodeGrant(
        config,
        new URL(this.callback + url.search),
        {
          expectedState: state,
          expectedNonce: login.nonce,
          pkceCodeVerifier: login.verifier,
          idTokenExpected: true,
        },
      );
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('Identité absente.');
      const account = hash(claims.iss, this.options.clientId, claims.sub);
      const token = randomBytes(32).toString('hex');
      this.invalidate(request);
      this.store.save(this.sessionKey(token), { account, name: displayName(claims) }, this.now());
      response.setHeader('Set-Cookie', [clear, this.cookie(SESSION, token, SESSION_SECONDS)]);
      this.pause(response, 0);
      this.redirect(response, login.destination);
    } catch {
      // Ne pas exposer codes, jetons ou réponses du fournisseur dans les journaux.
      this.failed(response, login.destination);
    }
  }

  async handle(request: IncomingMessage, response: ServerResponse, url: URL) {
    const path = url.pathname;
    if (path === '/api/auth/login' && request.method === 'GET') return this.login(response, url);
    if (path === '/api/auth/callback' && request.method === 'GET')
      return this.finish(request, response, url);
    if (path === '/api/auth/session' && request.method === 'GET') {
      const session = this.read(request);
      const autoLogin =
        this.options.autoLogin && !readCookie(request, PAUSE) && !readCookie(request, LOGIN);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(
        JSON.stringify(
          session
            ? { name: session.name, sessionId: session.sessionId }
            : { name: null, ...(autoLogin && { autoLogin: true }) },
        ),
      );
      return;
    }
    if (path === '/api/auth/logout' && request.method === 'POST') {
      if (request.headers.origin !== this.base.origin)
        throw new ClientError(403, 'Origine interdite.');
      this.invalidate(request);
      response.setHeader('Set-Cookie', [this.cookie(SESSION, '', 0), this.cookie(LOGIN, '', 0)]);
      this.pause(response, SESSION_SECONDS);
      return this.redirect(response, this.prefix + '/');
    }
    throw new ClientError(404, 'Cette adresse est introuvable.');
  }

  prune() {
    this.store.prune(this.now());
  }
}
