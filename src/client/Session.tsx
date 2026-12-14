import { useEffect, useEffectEvent, useState } from 'react';
import { loadIdentity, sessionRefreshEvent, ssoEnabled, type Identity } from './api';
import { Icon } from './icons';
import { appPath } from './paths';
import { ErrorNotice } from './ui';

export type Session = Identity & { loading: boolean; error?: string };

export function loginPath(room?: string) {
  const login = appPath('/api/auth/login');
  return room ? `${login}?room=${encodeURIComponent(room)}` : login;
}

export function useSession(inRoom: boolean) {
  const [session, setSession] = useState<Session>({ name: null, loading: ssoEnabled });

  const receive = useEffectEvent((identity: Identity | null, rejected: boolean) => {
    // Une salle ouverte reste attachée au siège de la session initiale.
    if (inRoom && (rejected || (identity && identity.sessionId !== session.sessionId))) {
      window.location.replace(appPath('/'));
      return;
    }
    if (identity) {
      // Une reprise de focus ou une session expirée ne doit pas interrompre un formulaire.
      const query = new URLSearchParams(window.location.search);
      const autoLogin =
        session.loading &&
        identity.autoLogin &&
        query.get('guest') !== '1' &&
        query.get('sso') !== 'error';
      setSession({ ...identity, autoLogin, loading: false });
    } else if (session.loading || rejected) {
      setSession({
        name: null,
        loading: false,
        error: 'Le SSO est indisponible. Vous pouvez continuer en invité.',
      });
    }
  });

  useEffect(() => {
    if (!ssoEnabled) return;
    let request: AbortController | undefined;
    function refresh(event?: Event) {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const rejected = event?.type === sessionRefreshEvent;
      void loadIdentity(AbortSignal.any([signal, AbortSignal.timeout(5000)]))
        .then((identity) => {
          if (!signal.aborted) receive(identity, rejected);
        })
        .catch(() => {
          if (!signal.aborted) receive(null, rejected);
        });
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    refresh();
    window.addEventListener(sessionRefreshEvent, refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', restore);
    return () => {
      request?.abort();
      window.removeEventListener(sessionRefreshEvent, refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', restore);
    };
  }, []);

  return session;
}

export function Logout() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function signOut() {
    setBusy(true);
    setError('');
    try {
      // La politique no-referrer masque l’origine des soumissions de formulaire.
      const response = await fetch(appPath('/api/auth/logout'), {
        method: 'POST',
        redirect: 'manual',
      });
      if (response.type !== 'opaqueredirect') throw new Error();
      window.location.replace(appPath('/'));
    } catch {
      setBusy(false);
      setError('Déconnexion impossible. Réessayez.');
    }
  }
  return (
    <div className="sso-logout">
      <button
        type="button"
        onClick={() => void signOut()}
        disabled={busy}
        className="button button-outline"
        aria-label="Se déconnecter"
        title="Se déconnecter de Poksin"
      >
        <Icon name="logout" size={17} />
        <span>Se déconnecter</span>
      </button>
      <ErrorNotice message={error} />
    </div>
  );
}

export function NameField({ session }: { session: Session }) {
  return (
    <label>
      Votre prénom
      <input
        key={session.sessionId ?? 'guest'}
        name="name"
        autoComplete={session.name ? 'off' : 'given-name'}
        defaultValue={session.name ?? ''}
        readOnly={!!session.name}
        aria-describedby={session.name ? 'sso-identity' : undefined}
        disabled={session.loading}
        placeholder={session.loading ? 'Vérification…' : 'Camille'}
        required={!session.name}
        maxLength={40}
      />
    </label>
  );
}

export function SessionAccess({ session, room }: { session: Session; room?: string }) {
  if (!ssoEnabled) return null;
  if (session.loading) {
    return (
      <div className="sso-access" role="status">
        Vérification de la session…
      </div>
    );
  }
  if (session.name) {
    return (
      <div className="sso-access sso-connected">
        <span id="sso-identity">
          <Icon name="check" size={17} /> Identité SSO
        </span>
        <Logout />
      </div>
    );
  }
  const failed = new URLSearchParams(window.location.search).get('sso') === 'error';
  const error = failed
    ? 'La connexion SSO a échoué. Vous pouvez réessayer ou continuer en invité.'
    : session.error;
  return (
    <div className="sso-access">
      <span className="sso-alternative">ou</span>
      <ErrorNotice message={error ?? ''} />
      <a className="button button-outline" href={loginPath(room)}>
        <Icon name="lock" size={17} /> Se connecter avec le SSO
      </a>
    </div>
  );
}
