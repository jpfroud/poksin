import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/bricolage-grotesque';
import './style.css';
import { ApiError, errorMessage, loadRoom, roomApi, sendAction, ssoEnabled } from './api';
import { Home, Join } from './Entrance';
import { Icon } from './icons';
import { readRoomId, roomPath, type RoomAction, type RoomView } from './model';
import { Room } from './Room';
import { loginPath, useSession } from './Session';
import { Logo } from './ui';
import { appBase, appPath } from './paths';

type Screen = 'home' | 'loading' | 'join' | 'room' | 'missing' | 'error';

function App() {
  const [id, setId] = useState(() => readRoomId(window.location.pathname));
  const [screen, setScreen] = useState<Screen>(() =>
    id
      ? 'loading'
      : [appBase, appPath('/')].includes(window.location.pathname)
        ? 'home'
        : 'missing',
  );
  const [connected, setConnected] = useState(false);
  const [streamVersion, setStreamVersion] = useState(0);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [failure, setFailure] = useState('');
  const live = useRef(false);
  const session = useSession(screen === 'room');

  function enter(view: RoomView) {
    setId(view.id);
    setRoom(view);
    setScreen('room');
    window.history.replaceState(null, '', roomPath(view.id));
  }

  useEffect(() => {
    if (screen === 'home' && session.autoLogin) {
      window.location.replace(loginPath());
      return;
    }
    if (!id || screen !== 'loading' || session.loading) return;
    const request = new AbortController();
    void loadRoom(id, request.signal)
      .then((view) => {
        if (request.signal.aborted) return;
        setRoom(view);
        setScreen('room');
      })
      .catch((caught: unknown) => {
        if (request.signal.aborted) return;
        if (caught instanceof ApiError && caught.status === 401) {
          // Un siège invité existant a priorité sur la connexion automatique.
          if (session.autoLogin) window.location.replace(loginPath(id));
          else setScreen('join');
        } else if (caught instanceof ApiError && caught.status === 404) setScreen('missing');
        else {
          setFailure(errorMessage(caught));
          setScreen('error');
        }
      });
    return () => request.abort();
  }, [screen, id, session.loading, session.sessionId, session.autoLogin]);

  useEffect(() => {
    if (!id || screen !== 'room') return;
    const exchange = new AbortController();
    const url = roomApi(id, '/events');
    const stream = new EventSource(streamVersion ? `${url}?resume=${streamVersion}` : url);
    let pending: number | undefined;
    function signedOut() {
      window.clearTimeout(pending);
      stream.close();
      exchange.abort();
      live.current = false;
      window.location.replace(appPath('/'));
    }
    if (ssoEnabled) stream.addEventListener('signed-out', signedOut);
    stream.addEventListener('handoff', () => {
      // Le pod sortant a déjà été retiré de la Route. Rejoindre le suivant aussitôt.
      stream.close();
      live.current = false;
      setStreamVersion((version) => version + 1);
    });
    stream.addEventListener('room', (event: MessageEvent<string>) => {
      if (exchange.signal.aborted) return;
      try {
        const view = JSON.parse(event.data) as RoomView;
        if (view.id === id) {
          window.clearTimeout(pending);
          live.current = true;
          setConnected(true);
          setRoom(view);
        }
      } catch {
        // The next complete snapshot can replace a malformed event.
      }
    });
    const refresh = () => {
      void loadRoom(id, exchange.signal)
        .then((view) => {
          if (!exchange.signal.aborted && !live.current) setRoom(view);
        })
        .catch((caught: unknown) => {
          if (exchange.signal.aborted || live.current) return;
          setConnected(false);
          if (!(caught instanceof ApiError)) return;
          if (caught.status === 401) {
            if (ssoEnabled) signedOut();
            else setScreen('join');
          }
          if (caught.status === 404) setScreen('missing');
        });
    };
    if (streamVersion) {
      // Sur une Route en cours de bascule, la première requête SSE peut rester
      // en attente sans déclencher onerror. Relire la salle et renouveler le flux
      // avant l'expiration du délai de grâce du siège.
      refresh();
      pending = window.setTimeout(() => {
        stream.close();
        setStreamVersion((version) => version + 1);
      }, 1200);
    }
    stream.onerror = () => {
      window.clearTimeout(pending);
      live.current = false;
      setConnected(false);
      refresh();
    };
    return () => {
      window.clearTimeout(pending);
      exchange.abort();
      live.current = false;
      stream.close();
    };
  }, [screen, id, streamVersion]);

  async function dispatch(action: RoomAction) {
    if (!id) return;
    const view = await sendAction(id, action, session.sessionId);
    if (!live.current) setRoom(view);
  }

  if (screen === 'home' && !session.loading && !session.autoLogin)
    return <Home session={session} onEnter={enter} />;
  if (screen === 'join' && id) return <Join id={id} session={session} onEnter={enter} />;
  if (screen === 'room' && room)
    return <Room room={room} connected={connected} signedIn={!!session.name} onAction={dispatch} />;

  return (
    <div className="entry-page">
      <header className="entry-header">
        <Logo />
      </header>
      <main className="entry-message">
        {screen === 'home' && <p role="status">Connexion en cours…</p>}
        {screen === 'loading' && <p role="status">Ouverture de la salle…</p>}
        {screen === 'missing' && (
          <>
            <h1>Salle introuvable</h1>
            <p>Vérifiez le lien d’invitation. Une salle expire après 90 jours sans activité.</p>
          </>
        )}
        {screen === 'error' && (
          <>
            <h1>Connexion interrompue</h1>
            <p>{failure}</p>
            <button
              className="button button-primary"
              type="button"
              onClick={() => setScreen('loading')}
            >
              <Icon name="refresh" size={17} /> Réessayer
            </button>
          </>
        )}
        {screen === 'missing' && (
          <a className="button button-outline" href={appPath('/')}>
            <Icon name="back" size={17} /> Revenir à l’accueil
          </a>
        )}
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
