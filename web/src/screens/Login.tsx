import { useEffect, useRef, useState } from 'react';
import type { MeDTO, PublicConfigDTO } from '../../../shared/types';
import { ThemeToggle } from '../components/ThemeToggle';
import { ApiFailure, api, get } from '../lib/api';
import { useTheme } from '../lib/theme';

interface GoogleId {
  accounts: {
    id: {
      initialize(opts: { client_id: string; callback: (r: { credential: string }) => void; ux_mode?: string; auto_select?: boolean; use_fedcm_for_button?: boolean }): void;
      renderButton(el: HTMLElement, opts: Record<string, unknown>): void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleId;
  }
}

let gsi: Promise<void> | null = null;
function loadGsi(): Promise<void> {
  gsi ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    // Serbian in Latin script (the button's own locale option alone gives Cyrillic).
    s.src = 'https://accounts.google.com/gsi/client?hl=sr-Latn';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gsi = null;
      reject(new Error('Google prijava nije mogla da se učita.'));
    };
    document.head.appendChild(s);
  });
  return gsi;
}

export function LoginScreen({ config, onSignedIn }: { config: PublicConfigDTO; onSignedIn: (me: MeDTO) => void }) {
  const params = new URLSearchParams(location.search);
  const invite = params.get('invite');
  const setup = params.get('setup');
  const [dark] = useTheme();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteFor, setInviteFor] = useState<string | null>(null);
  const [devName, setDevName] = useState('');
  const button = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!invite) return;
    get<{ email: string }>(`/api/invite/${encodeURIComponent(invite)}`)
      .then((r) => setInviteFor(r.email))
      .catch((err: unknown) => setError(err instanceof ApiFailure ? err.message : 'Pozivnica ne važi.'));
  }, [invite]);

  const finish = (me: MeDTO) => {
    history.replaceState(null, '', location.pathname);
    onSignedIn(me);
  };

  useEffect(() => {
    if (!config.googleClientId) return;
    let alive = true;
    loadGsi()
      .then(() => {
        if (!alive || !button.current || !window.google) return;
        window.google.accounts.id.initialize({
          client_id: config.googleClientId!,
          use_fedcm_for_button: true,
          callback: async ({ credential }) => {
            setBusy(true);
            setError(null);
            try {
              const r = await api<{ me: MeDTO }>('POST', '/api/auth/google', { credential, invite, setup });
              finish(r.me);
            } catch (err) {
              setError(err instanceof ApiFailure ? err.message : 'Prijava nije uspela.');
            } finally {
              setBusy(false);
            }
          },
        });
        button.current.innerHTML = '';
        window.google.accounts.id.renderButton(button.current, { theme: dark ? 'filled_black' : 'outline', size: 'large', shape: 'pill', text: 'continue_with', locale: 'sr-Latn', width: 280 });
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : 'Google prijava nije dostupna.'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.googleClientId, dark]);

  const devLogin = async () => {
    try {
      const r = await api<{ me: MeDTO }>('POST', '/api/auth/dev', { name: devName });
      finish(r.me);
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Nije uspelo.');
    }
  };
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center px-6 py-10 text-center">
      <div className="absolute top-[calc(env(safe-area-inset-top)+1rem)] right-4">
        <ThemeToggle />
      </div>
      <div className="animate-pop flex size-20 items-center justify-center rounded-3xl bg-accent text-5xl shadow-lg" aria-hidden>
        🚗
      </div>
      <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-text">
        Polovniji<span className="text-accent-text">Automobili</span>
      </h1>
      <p className="mt-2 max-w-xs text-text-muted">Svi polovnjaci. Bez plaćenih na vrhu. Sa istorijom cena i alarmima koji stvarno stižu na vreme.</p>

      <div className="mt-8 w-full max-w-xs">
        {setup && <p className="mb-4 rounded-xl bg-accent-tint p-3 text-sm text-accent-text">🔑 Podešavanje admina: prijavi se svojim Google nalogom.</p>}
        {inviteFor && (
          <p className="mb-4 rounded-xl bg-good-tint p-3 text-sm text-good-text">
            🎉 Pozvan si! Prijavi se Google nalogom <b>{inviteFor}</b>.
          </p>
        )}
        {config.googleClientId ? (
          <div ref={button} className={`flex min-h-11 justify-center ${busy ? 'pointer-events-none opacity-50' : ''}`} />
        ) : (
          <p className="rounded-xl bg-warn-tint p-3 text-sm text-warn-text">🛠️ Prijava preko Google-a još nije podešena. Admin je uključuje uskoro.</p>
        )}
        {error && (
          <p className="mt-4 rounded-xl bg-bad-tint p-3 text-sm text-bad-text" role="alert">
            {error}
          </p>
        )}
        {!invite && !setup && <p className="mt-6 text-xs text-text-muted">Aplikacija je privatna: ulaz samo uz pozivnicu.</p>}
        {config.devLogin && local && (
          <div className="mt-8 rounded-2xl p-3 ring-1 ring-border ring-dashed">
            <p className="label">Lokalni razvoj</p>
            <div className="flex gap-2">
              <input className="field" placeholder="Ime" aria-label="Ime za lokalnu prijavu" value={devName} onChange={(e) => setDevName(e.target.value)} />
              <button type="button" className="btn-soft" disabled={!devName.trim()} onClick={devLogin}>
                Uđi
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
