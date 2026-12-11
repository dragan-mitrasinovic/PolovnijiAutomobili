import '@fontsource-variable/inter';
import './index.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MeDTO, PublicConfigDTO } from '../../shared/types';
import { App } from './App';
import { Spinner } from './components/ui';
import { api, get, onSignedOut } from './lib/api';
import { startLive, stopLive } from './lib/live';
import { configState, meState } from './lib/state';
import { useStore } from './lib/store';
import { Toasts } from './lib/toast';
import { LoginScreen } from './screens/Login';

function Root() {
  const me = useStore(meState);
  const config = useStore(configState);
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');

  useEffect(() => {
    const boot = async () => {
      try {
        configState.set(await get<PublicConfigDTO>('/api/config'));
        meState.set((await get<{ me: MeDTO | null }>('/api/session')).me);
        setState('ready');
      } catch {
        setState('offline');
      }
    };
    void boot();
    return onSignedOut(() => meState.set(null));
  }, []);

  useEffect(() => {
    if (!me) return;
    startLive();
    return stopLive;
  }, [me]);

  if (state === 'offline') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center p-6 text-center">
        <p className="text-5xl">📡</p>
        <p className="mt-3 font-bold text-text">Server se ne javlja.</p>
        <button type="button" className="btn-primary mt-4" onClick={() => location.reload()}>
          Probaj ponovo
        </button>
      </div>
    );
  }
  if (state === 'loading' || !config) return <Spinner />;
  if (!me) return <LoginScreen config={config} onSignedIn={(m) => meState.set(m)} />;
  return (
    <App
      onSignOut={async () => {
        await api('POST', '/api/auth/logout', {}).catch(() => {});
        meState.set(null);
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
    <Toasts />
  </StrictMode>,
);
