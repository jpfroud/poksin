import type { RoomAction, RoomView } from './model';
import { appPath } from './paths';

export const ssoEnabled = !!document.querySelector('meta[name="poksin-sso"][content="enabled"]');
export const sessionRefreshEvent = 'poksin:refresh-session';
export type Identity = { name: string | null; sessionId?: string; autoLogin?: boolean };

export async function loadIdentity(signal: AbortSignal): Promise<Identity> {
  const response = await fetch(appPath('/api/auth/session'), { cache: 'no-store', signal });
  if (!response.ok) throw new Error('Session indisponible.');
  const data = await response.json();
  if (data?.name === null) return { name: null, autoLogin: data.autoLogin === true };
  if (
    typeof data?.name !== 'string' ||
    !data.name.trim() ||
    typeof data.sessionId !== 'string' ||
    !data.sessionId
  ) {
    throw new Error('Session invalide.');
  }
  return { name: data.name, sessionId: data.sessionId };
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const roomApi = (id: string, suffix = '') =>
  appPath(`/api/rooms/${encodeURIComponent(id)}${suffix}`);

async function request(
  path: string,
  { body, signal, sessionId }: { body?: unknown; signal?: AbortSignal; sessionId?: string },
): Promise<RoomView> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...(signal ? { signal } : {}),
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(ssoEnabled && { 'X-Poksin-Auth': sessionId ?? 'guest' }),
            },
            body: JSON.stringify(body),
          }),
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new Error('La connexion a été interrompue. Réessayez dans un instant.', { cause: error });
  }

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // Une invitation sans siège renvoie aussi 401 lors de la première lecture.
    if (ssoEnabled && response.status === 401 && body !== undefined) {
      window.dispatchEvent(new Event(sessionRefreshEvent));
    }
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : 'Cette action est indisponible pour le moment.';
    throw new ApiError(response.status, message);
  }
  if (!data || typeof data !== 'object' || !('id' in data)) {
    throw new Error('La salle est indisponible pour le moment.');
  }
  return data as RoomView;
}

export const loadRoom = (id: string, signal?: AbortSignal) => request(roomApi(id), { signal });
export const createRoom = (name: string, title: string, sessionId?: string) =>
  request(appPath('/api/rooms'), { body: { name, ...(title ? { title } : {}) }, sessionId });
export const joinRoom = (id: string, name: string, spectator: boolean, sessionId?: string) =>
  request(roomApi(id, '/join'), { body: { name, spectator }, sessionId });
export const sendAction = (id: string, action: RoomAction, sessionId?: string) =>
  request(roomApi(id, '/actions'), { body: action, sessionId });

export function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'Une erreur est survenue. Réessayez dans un instant.';
}
