import { LogOut, Send, Shield } from 'lucide-react';
import { useState } from 'react';
import { LIMITS } from '../../../shared/filters';
import { CITY_NAMES } from '../../../shared/geo';
import { formatHm, parseHm } from '../../../shared/time';
import type { ListingCard as Card, MeDTO } from '../../../shared/types';
import { ListingCard } from '../components/ListingCard';
import { Sheet } from '../components/Sheet';
import { ThemeToggle } from '../components/ThemeToggle';
import { PageHeader, Section, Toggle } from '../components/ui';
import { setHidden } from '../lib/actions';
import { api } from '../lib/api';
import { CHANGELOG } from '../lib/changelog';
import { useGet } from '../lib/data';
import { Link } from '../lib/router';
import { meState } from '../lib/state';
import { useStore } from '../lib/store';
import { toast } from '../lib/toast';
import { APP_VERSION } from '../lib/version';

export function ProfileScreen({ onSignOut }: { onSignOut: () => void }) {
  const me = useStore(meState)!;
  const [name, setName] = useState(me.name);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [newsOpen, setNewsOpen] = useState(false);
  const hidden = useGet<Card[]>(hiddenOpen ? '/api/hidden' : null);

  const update = async (body: Partial<Omit<MeDTO, 'id' | 'email' | 'role'>>) => {
    try {
      meState.set(await api<MeDTO>('PATCH', '/api/me', body));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    }
  };
  const quietOn = me.quietStart !== null && me.quietEnd !== null;

  return (
    <div className="pb-28">
      <PageHeader title="Profil" />
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <div className="card flex items-center gap-3 p-4">
          <div className="flex size-12 items-center justify-center rounded-full bg-accent text-xl font-extrabold text-on-accent" aria-hidden>
            {me.name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="truncate text-lg font-bold text-text">{me.name}</p>
            <p className="truncate text-sm text-text-muted">{me.email}</p>
          </div>
        </div>

        <Section title="Podešavanja">
          <div className="card divide-y divide-border px-4">
            <label className="block py-3">
              <span className="label">Ime</span>
              <input className="field" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== me.name && update({ name })} />
            </label>
            <label className="block py-3">
              <span className="label">Moj grad (za udaljenost)</span>
              <select className="field" value={me.homeCity} onChange={(e) => update({ homeCity: e.target.value })}>
                {CITY_NAMES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center justify-between gap-4 py-3">
              <span>
                <span className="block text-[15px] font-medium text-text">Tamna tema</span>
                <span className="block text-xs text-text-muted">Prati telefon dok je ne promeniš</span>
              </span>
              <ThemeToggle />
            </div>
          </div>
        </Section>

        <Section title="Mejl obaveštenja">
          <div className="card divide-y divide-border px-4">
            <Toggle label="Šalji mi mejlove" hint="Najviše jedan mejl na 15 minuta, sve novo u njemu" checked={!me.alertsPaused} onChange={(v) => update({ alertsPaused: !v })} />
            <Toggle
              label="Tiho vreme"
              hint="Noću čuvamo obaveštenja i šaljemo ih ujutru"
              checked={quietOn}
              onChange={(v) => update(v ? { quietStart: 23 * 60, quietEnd: 7 * 60 } : { quietStart: null, quietEnd: null })}
            />
            {quietOn && (
              <div className="flex items-center gap-2 py-3">
                <input
                  type="time"
                  className="field"
                  aria-label="Tiho vreme od"
                  value={formatHm(me.quietStart!)}
                  onChange={(e) => {
                    const v = parseHm(e.target.value);
                    if (v !== null) void update({ quietStart: v, quietEnd: me.quietEnd });
                  }}
                />
                <span className="text-text-muted">do</span>
                <input
                  type="time"
                  className="field"
                  aria-label="Tiho vreme do"
                  value={formatHm(me.quietEnd!)}
                  onChange={(e) => {
                    const v = parseHm(e.target.value);
                    if (v !== null) void update({ quietStart: me.quietStart, quietEnd: v });
                  }}
                />
              </div>
            )}
          </div>
        </Section>

        <Section title="Ostalo">
          <div className="grid gap-2">
            <button type="button" className="btn-soft justify-start" onClick={() => setHiddenOpen(true)}>
              🙈 Sakriveni oglasi
            </button>
            <button type="button" className="btn-soft justify-start" onClick={() => setNewsOpen(true)}>
              ✨ Šta je novo
            </button>
            {me.role === 'admin' && (
              <Link href="/admin" className="btn-soft justify-start">
                <Shield size={18} /> Admin
              </Link>
            )}
            <button type="button" className="btn-soft justify-start text-bad-text" onClick={onSignOut}>
              <LogOut size={18} /> Odjavi se
            </button>
          </div>
        </Section>
        <Feedback />
        <p className="mt-8 text-center text-xs text-text-muted">
          PolovnijiAutomobili v{APP_VERSION} · podaci sa polovniautomobili.com, samo za ličnu upotrebu
        </p>
      </main>

      <Sheet open={hiddenOpen} onClose={() => setHiddenOpen(false)} title="Sakriveni oglasi">
        {hidden.data && !hidden.data.length && <p className="py-6 text-center text-sm text-text-muted">Ništa nije sakriveno.</p>}
        <div className="space-y-2.5">
          {(hidden.data ?? []).map((c) => (
            <ListingCard
              key={c.id}
              card={c}
              extra={
                <button
                  type="button"
                  className="pointer-events-auto relative z-20 mt-1 text-sm font-bold text-accent-text"
                  onClick={async () => {
                    await setHidden(c.id, false);
                    hidden.setData((list) => list?.filter((x) => x.id !== c.id));
                  }}
                >
                  Vrati u pretragu
                </button>
              }
            />
          ))}
        </div>
      </Sheet>
      <Sheet open={newsOpen} onClose={() => setNewsOpen(false)} title="Šta je novo">
        {CHANGELOG.map((r) => (
          <div key={r.version} className="mb-5">
            <h3 className="font-bold text-text">
              {r.title} <span className="text-sm font-normal text-text-muted">· v{r.version} · {r.date}</span>
            </h3>
            <ul className="mt-2 space-y-1.5 text-sm text-text">
              {r.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        ))}
      </Sheet>
    </div>
  );
}


function Feedback() {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try {
      await api('POST', '/api/feedback', { text });
      setText('');
      toast('💌 Hvala! Poruka je poslata.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    } finally {
      setSending(false);
    }
  };
  return (
    <Section title="Predlozi i komentari">
      <div className="card p-4">
        <p className="text-sm text-text-muted">Ovde možeš da pošalješ bilo šta: ideje, predloge za poboljšanje, šta ne radi kako treba ili samo komentar. Poruka stiže autoru aplikacije mejlom, a odgovor stiže na tvoj mejl.</p>
        <textarea
          className="field mt-3 min-h-32"
          maxLength={LIMITS.feedback}
          placeholder="Npr. bilo bi super kad bi…"
          aria-label="Predlog ili komentar"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="mt-2 flex justify-end">
          <button type="button" className="btn-primary" disabled={sending || !text.trim()} onClick={send}>
            <Send size={18} /> Pošalji
          </button>
        </div>
      </div>
    </Section>
  );
}
