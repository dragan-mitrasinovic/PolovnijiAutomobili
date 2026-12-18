import { Copy, Pause, Play, RefreshCw, Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatInt } from '../../../shared/format';
import { COLLECTOR_RATE } from '../../../shared/types';
import type { CollectorEventKind, CollectorStatusDTO, InviteDTO, TelemetryBucketDTO, TelemetryDTO, UserAdminDTO } from '../../../shared/types';
import { ACTIVITY_PARTS, ActivityChart } from '../components/Charts';
import { Empty, ErrorBox, PageHeader, Section, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { useGet } from '../lib/data';
import { back } from '../lib/router';
import { meState } from '../lib/state';
import { useStore } from '../lib/store';
import { ago, dateTime } from '../lib/time';
import { toast } from '../lib/toast';

const JOB_LABELS: Record<string, string> = {
  probe: 'Novi oglasi (provera brojača, na 10 min)',
  sitemap: 'Sitemap (sigurnosna mreža)',
  watched: 'Omiljeni i alarmi (svakog sata)',
  sweep: 'Trećina marki (svake noći)',
};

const MAIL_STATE: Record<NonNullable<InviteDTO['mail']>, string> = {
  pending: '📤 mejl se šalje',
  sent: '📧 mejl poslat',
  failed: '⚠️ mejl nije stigao, pošalji link',
};

function copy(text: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => toast('📋 Kopirano.'))
    .catch(() => toast('Kopiraj ručno: ' + text));
}

function Collector() {
  const { data: s, error, reload, loading, setData } = useGet<CollectorStatusDTO>('/api/admin/collector');
  const [draftRate, setDraftRate] = useState<number | null>(null);
  const [savingRate, setSavingRate] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const active = s && Object.keys(s.running).length > 0;
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(reload, active ? 5000 : 15_000);
    return () => clearTimeout(t);
  }, [reload, loading, active]);
  if (error && !s) return <ErrorBox message={error} onRetry={reload} />;
  if (!s) return <Spinner />;
  const rate = draftRate ?? s.requestsPerSecond;
  const rateLabel = rate === null ? 'Bez ograničenja' : `${rate.toLocaleString('sr-Latn', { minimumFractionDigits: 2 })} zahteva/s`;
  const post = async (body: { run?: string; paused?: boolean; requestsPerSecond?: number }) => {
    const { requestsPerSecond } = body;
    if (requestsPerSecond !== undefined) setSavingRate(true);
    if (body.run) setStarting(body.run);
    try {
      await api('POST', '/api/admin/collector', body);
      if (requestsPerSecond !== undefined) {
        setData((prev) => prev && { ...prev, requestsPerSecond });
        setDraftRate(null);
        toast('Brzina slanja zahteva je sačuvana.');
      }
      if (body.run) toast('Provera je pokrenuta.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    } finally {
      if (requestsPerSecond !== undefined) setSavingRate(false);
      if (body.run) setStarting(null);
      reload();
    }
  };
  const ok = s.health.state === 'ok';
  const limited = s.dailyLimit > 0 && s.requestsToday >= s.dailyLimit;
  const waiting = limited || (!ok && (s.health.nextTryAt ?? 0) > Date.now());
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between gap-3">
        <p className={`text-sm font-bold ${s.paused ? 'text-warn-text' : ok ? 'text-good-text' : 'text-bad-text'}`}>
          {!s.enabled ? '⚪ Isključen na ovom serveru' : s.paused ? '⏸️ Pauziran' : limited ? 'Dnevni limit dostignut' : ok ? '🟢 Radi' : `🔴 Pauza zbog greške od ${s.health.since ? ago(s.health.since) : '?'}`}
        </p>
        <button type="button" className="chip" disabled={!s.enabled} onClick={() => post({ paused: !s.paused })}>
          {s.paused ? <Play size={15} /> : <Pause size={15} />} {s.paused ? 'Nastavi' : 'Pauziraj'}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-bad-text">Status nije osvežen: {error}</p>}
      {limited && <p className="mt-2 text-xs text-warn-text">Novi zahtevi čekaju ponoć (UTC).</p>}
      {!ok && s.health.lastError && (
        <p className="mt-2 rounded-lg bg-bad-tint p-2 text-xs text-bad-text">
          {s.health.lastError}
          {s.health.nextTryAt ? ` · sledeći pokušaj ${dateTime(s.health.nextTryAt)}` : ''}
        </p>
      )}
      {s.enabled && (
        <div className="mt-3 rounded-xl bg-surface-2 p-3 text-sm">
          <div className="flex flex-wrap justify-between gap-1">
            <label htmlFor="collector-rate" className="font-semibold">Brzina slanja zahteva</label>
            <output htmlFor="collector-rate" className="tabular-nums">{rateLabel}</output>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <input id="collector-rate" type="range" {...COLLECTOR_RATE} className="min-w-0 flex-1 accent-accent"
              value={rate ?? COLLECTOR_RATE.max} aria-valuetext={rateLabel} disabled={savingRate}
              onChange={(e) => setDraftRate(e.currentTarget.valueAsNumber)} />
            <button type="button" className="chip" disabled={savingRate || draftRate === null || draftRate === s.requestsPerSecond}
              onClick={() => draftRate !== null && post({ requestsPerSecond: draftRate })}>
              {savingRate ? 'Čuvanje…' : 'Sačuvaj'}
            </button>
          </div>
        </div>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        {[
          ['Aktivnih', s.counts.active],
          ['Skinutih', s.counts.removed],
          ['Sa detaljima', s.counts.withDetails],
          ['Čeka detalje', s.counts.pendingDetails],
          ['U pripremi na PA', s.counts.drafts],
          ['Zahteva danas', s.requestsToday],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl bg-surface-2 p-2">
            <dt className="text-xs text-text-muted">{k}</dt>
            <dd className="font-bold text-text tabular-nums">{formatInt(Number(v))}</dd>
          </div>
        ))}
      </dl>
      {!s.baselineDone && s.running.sweep && <p className="mt-3 rounded-lg bg-warn-tint p-2 text-xs text-warn-text">⏳ Prvo punjenje baze je u toku (dva-tri sata za sve oglase, pa detalji tokom narednih dana).</p>}
      <ul className="mt-3 divide-y divide-border text-sm">
        {Object.entries(JOB_LABELS).map(([job, label]) => {
          const run = s.jobs[job];
          const live = s.running[job];
          const progress = live?.progress;
          const pending = starting === job;
          return (
            <li key={job} className="flex items-start gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-text">{label}</p>
                {pending && <p role="status" className="text-xs text-accent-text">Pokretanje…</p>}
                {live && (
                  <div role="status" className="my-2 rounded-lg bg-accent-tint p-2 text-xs text-accent-text tabular-nums">
                    <p className="font-bold">{waiting ? 'Čeka nastavak' : 'U toku'} · početak: {dateTime(live.startedAt)}</p>
                    <p className="mt-1">{live.detail}</p>
                    {progress && (
                      <>
                        <progress className="mt-2 block h-2 w-full accent-accent" aria-label={label} max={progress.total} value={progress.done} />
                        <p className="mt-1">{progress.done}/{progress.total} {progress.unit} · {Math.floor(100 * progress.done / progress.total)}%</p>
                      </>
                    )}
                  </div>
                )}
                <p className={`text-xs ${run && !run.ok ? 'text-bad-text' : 'text-text-muted'}`}>
                  {run ? `Poslednji rezultat · ${run.ok ? 'uspešno' : 'greška'} · ${ago(run.at)} · ${run.info}` : 'Još nema rezultata'}
                </p>
              </div>
              <button type="button" className="rounded-full p-2 text-text-muted ring-1 ring-border disabled:opacity-50"
                disabled={!s.enabled || s.paused || !!live || !!starting} aria-label={`Pokreni: ${label}`} onClick={() => post({ run: job })}>
                <RefreshCw size={15} className={pending || (live && !waiting) ? 'animate-spin' : ''} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-text-muted">Sledeći noćni prolaz: {s.nextSweepAt ? dateTime(s.nextSweepAt) : '–'}</p>
      <div className="mt-3 rounded-xl bg-surface-2 p-3 text-sm">
        <p className="font-semibold text-text">📮 Mejl: {s.mail.configured ? (s.mail.pausedUntil ? `pauziran do ${dateTime(s.mail.pausedUntil)} (dnevni limit)` : 'uključen') : 'nije podešen (RESEND_API_KEY)'}</p>
        <p className="text-xs text-text-muted">
          Poslato u poslednja 24 h: {s.mail.sentToday}
          {s.mail.lastError ? ` · poslednja greška: ${s.mail.lastError}` : ''}
        </p>
      </div>
    </div>
  );
}

const EVENT_LABELS: Record<CollectorEventKind, string> = {
  start: '🚀 Server pokrenut',
  stop: '⏹️ Server zaustavljen',
  paused: '⏸️ Pauziran',
  resumed: '▶️ Nastavljen',
  backoff: '🟠 PA pravi problem, pauza',
  refused: '⛔ PA odbio zahtev',
  recovered: '🟢 PA ponovo odgovara',
  alarm: '📧 Alarm poslat adminima',
  job_failed: '❌ Posao nije uspeo',
  daily_limit: '🧮 Dnevni limit zahteva, čeka ponoć',
};

const PERIODS = [
  { days: 2, label: '48 h' },
  { days: 7, label: '7 dana' },
  { days: 30, label: '30 dana' },
] as const;

const hours = (min: number) => (min < 60 ? `${min} min` : `${formatInt(Math.round(min / 6) / 10)} h`);

function describeBucket(b: TelemetryBucketDTO, bucketMs: number): string {
  const parts = [`${dateTime(b.at)}–${dateTime(b.at + bucketMs).split(' ').at(-1)}`, `${formatInt(b.requests)} zahteva`];
  if (b.refused) parts.push(`${b.refused} odbijeno`);
  if (b.serverErrors) parts.push(`${b.serverErrors} × 5xx`);
  if (b.networkErrors) parts.push(`${b.networkErrors} bez odgovora`);
  if (b.avgMs !== null) parts.push(`odgovor ${formatInt(b.avgMs)} ms`);
  if (b.newCars) parts.push(`${b.newCars} novih`);
  if (b.backoffMin) parts.push(`${hours(b.backoffMin)} u problemu`);
  if (b.pausedMin) parts.push(`${hours(b.pausedMin)} pauziran`);
  return parts.join(' · ');
}

function History() {
  const [days, setDays] = useState<number>(2);
  const { data: t, error, reload } = useGet<TelemetryDTO>(`/api/admin/telemetry?days=${days}`);
  useEffect(() => {
    const id = setInterval(reload, 60_000);
    return () => clearInterval(id);
  }, [reload]);
  const [all, setAll] = useState(false);
  return (
    <div className="card p-4">
      <div className="flex gap-2">
        {PERIODS.map((p) => (
          <button key={p.days} type="button" aria-pressed={days === p.days} className={`chip ${days === p.days ? 'chip-on' : ''}`} onClick={() => setDays(p.days)}>
            {p.label}
          </button>
        ))}
      </div>
      {error && !t ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : !t ? (
        <Spinner />
      ) : (
        <>
          <div className="mt-3">
            <ActivityChart buckets={t.buckets} bucketMs={t.bucketMs} xFmt={dateTime} describe={describeBucket} />
          </div>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
            {ACTIVITY_PARTS.map((p) => (
              <li key={p.key} className="flex items-center gap-1">
                <span className="inline-block size-2.5 rounded-sm" style={{ background: p.color }} /> {p.label}
              </li>
            ))}
            <li className="flex items-center gap-1">
              <span className="inline-block size-2.5 rounded-sm bg-bad/30" /> PA u problemu
            </li>
            <li className="flex items-center gap-1">
              <span className="inline-block size-2.5 rounded-sm bg-text-muted/25" /> pauziran
            </li>
          </ul>
          <p className="mt-1 text-xs text-text-muted">{t.bucketMs > 3_600_000 ? 'Jedan stubić je 6 sati.' : 'Jedan stubić je jedan sat.'} Pređi preko stubića za brojeve.</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            {[
              ['Zahteva', formatInt(t.totals.requests)],
              ['Odbijeno', formatInt(t.totals.refused)],
              ['Greške servera', formatInt(t.totals.serverErrors)],
              ['Bez odgovora', formatInt(t.totals.networkErrors)],
              ['Prosečan odgovor', t.totals.avgMs === null ? '–' : `${formatInt(t.totals.avgMs)} ms`],
              ['Novih automobila', formatInt(t.totals.newCars)],
              ['PA u problemu', hours(t.totals.backoffMin)],
              ['Pauziran', hours(t.totals.pausedMin)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-surface-2 p-2">
                <dt className="text-xs text-text-muted">{k}</dt>
                <dd className="font-bold text-text tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <h3 className="mt-4 text-sm font-bold text-text">Događaji</h3>
          {!t.events.length ? (
            <p className="mt-1 text-xs text-text-muted">Ništa u ovom periodu.</p>
          ) : (
            <ul className="mt-1 divide-y divide-border text-sm">
              {(all ? t.events : t.events.slice(0, 15)).map((e, i) => (
                <li key={`${e.at}-${i}`} className="py-2">
                  <p className={`font-semibold ${e.kind === 'refused' || e.kind === 'alarm' || e.kind === 'job_failed' ? 'text-bad-text' : 'text-text'}`}>
                    {EVENT_LABELS[e.kind] ?? e.kind} <span className="text-xs font-normal text-text-muted">· {dateTime(e.at)}</span>
                  </p>
                  {e.detail && <p className="text-xs break-words text-text-muted">{e.detail}</p>}
                </li>
              ))}
            </ul>
          )}
          {!all && t.events.length > 15 && (
            <button type="button" className="chip mt-2" onClick={() => setAll(true)}>
              Prikaži sve ({t.events.length})
            </button>
          )}
        </>
      )}
    </div>
  );
}

function People() {
  const me = useStore(meState);
  const users = useGet<UserAdminDTO[]>('/api/admin/users');
  const invites = useGet<InviteDTO[]>('/api/admin/invites');
  const [email, setEmail] = useState('');
  const invite = async () => {
    try {
      const inv = await api<InviteDTO>('POST', '/api/admin/invites', { email });
      invites.setData((list) => [inv, ...(list ?? [])]);
      setEmail('');
      if (inv.mail) {
        toast(`📧 Pozivnica ide mejlom na ${inv.email}.`);
        // The outbox sends within seconds: show whether it went out.
        setTimeout(invites.reload, 10_000);
      } else copy(inv.url);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    }
  };
  return (
    <>
      <Section title="Pozovi drugara">
        <div className="card p-4">
          <p className="text-sm text-text-muted">Upiši njegov Gmail: pozivnica mu stiže mejlom. Link radi samo za taj Google nalog, 7 dana, jednom.</p>
          <div className="mt-2 flex gap-2">
            <input className="field" type="email" inputMode="email" placeholder="drugar@gmail.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <button type="button" className="btn-primary shrink-0" disabled={!email.includes('@')} onClick={invite}>
              <UserPlus size={18} /> Pozovi
            </button>
          </div>
          <ul className="mt-3 divide-y divide-border">
            {(invites.data ?? []).map((i) => {
              const state = i.usedAt ? '✅ iskorišćena' : i.revokedAt ? '🚫 povučena' : i.expiresAt < Date.now() ? '⌛ istekla' : '⏳ čeka';
              const open = !i.usedAt && !i.revokedAt && i.expiresAt > Date.now();
              return (
                <li key={i.id} className="flex items-center gap-2 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-text">{i.email}</p>
                    <p className="text-xs text-text-muted">
                      {state} · {ago(i.createdAt)}
                      {open && i.mail && ` · ${MAIL_STATE[i.mail]}`}
                    </p>
                  </div>
                  {open && (
                    <>
                      <button type="button" className="rounded-full p-2 ring-1 ring-border" aria-label="Kopiraj link" onClick={() => copy(i.url)}>
                        <Copy size={15} />
                      </button>
                      <button
                        type="button"
                        className="rounded-full p-2 text-bad-text ring-1 ring-border"
                        aria-label="Povuci pozivnicu"
                        onClick={async () => {
                          await api('DELETE', `/api/admin/invites/${i.id}`);
                          invites.reload();
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </Section>
      <Section title="Ljudi">
        {users.data && users.data.length <= 1 && <Empty emoji="🧍" title="Za sada samo ti" />}
        <ul className="card divide-y divide-border px-4">
          {(users.data ?? []).map((u) => (
            <li key={u.id} className="flex items-center gap-2 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-text">
                  {u.name} {u.role === 'admin' && <span className="text-xs text-accent-text">· admin</span>}
                </p>
                <p className="truncate text-xs text-text-muted">
                  {u.email} · {u.lastSeenAt ? `viđen ${ago(u.lastSeenAt)}` : 'nije se javljao'}
                </p>
              </div>
              {u.role !== 'admin' && u.id !== me?.id && (
                <button
                  type="button"
                  className="rounded-full p-2 text-bad-text ring-1 ring-border"
                  aria-label={`Ukloni ${u.name}`}
                  onClick={async () => {
                    if (!confirm(`Ukloniti ${u.name}? Biće odjavljen i više neće dobijati obaveštenja.`)) return;
                    await api('DELETE', `/api/admin/users/${u.id}`);
                    users.reload();
                  }}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

export function AdminScreen() {
  const me = useStore(meState);
  if (me?.role !== 'admin') return <Empty emoji="🔒" title="Samo za admina" />;
  return (
    <div className="pb-28">
      <PageHeader title="Admin" onBack={() => back('/profil')} />
      <main className="mx-auto max-w-2xl px-4 pt-3">
        <Section title="Kolektor">
          <Collector />
        </Section>
        <Section title="Istorija kolektora">
          <History />
        </Section>
        <People />
      </main>
    </div>
  );
}
