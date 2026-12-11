import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

export function Spinner({ label = 'Učitavam…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-text-muted" role="status">
      <Loader2 className="animate-spin" size={20} />
      <span className="text-sm">{label}</span>
    </div>
  );
}

export function Empty({ emoji, title, children }: { emoji: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="animate-pop text-5xl" aria-hidden>
        {emoji}
      </div>
      <h3 className="mt-3 text-lg font-bold text-text">{title}</h3>
      {children && <div className="mt-1.5 max-w-xs text-sm text-text-muted">{children}</div>}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="m-4 rounded-2xl bg-bad-tint p-4 text-sm text-bad-text ring-1 ring-bad/30">
      <p className="font-semibold">{message}</p>
      {onRetry && (
        <button type="button" className="mt-2 font-bold underline" onClick={onRetry}>
          Probaj ponovo
        </button>
      )}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-xl bg-surface-2 p-1 ring-1 ring-border">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`flex-1 rounded-lg px-2 py-1.5 text-sm font-semibold transition ${value === v ? 'bg-surface text-text shadow-sm ring-1 ring-border' : 'text-text-muted'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 py-2">
      <span>
        <span className="block text-[15px] font-medium text-text">{label}</span>
        {hint && <span className="block text-xs text-text-muted">{hint}</span>}
      </span>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="relative h-7 w-12 shrink-0 rounded-full bg-surface-2 ring-1 ring-border transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-accent after:absolute after:top-0.5 after:left-0.5 after:size-6 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5"
      />
    </label>
  );
}

export function ChipToggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`chip ${on ? 'chip-on' : ''}`}>
      {children}
    </button>
  );
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="text-[13px] font-bold tracking-wide text-text-muted uppercase">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function PageHeader({ title, children, onBack }: { title: string; children?: ReactNode; onBack?: () => void }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-page/95 pt-[env(safe-area-inset-top)] transition-[background-color]">
      <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-3">
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Nazad" className="-ml-1 rounded-full p-2 text-text transition hover:bg-surface-2">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        )}
        <h1 className="min-w-0 flex-1 truncate text-lg font-extrabold text-text">{title}</h1>
        {children}
      </div>
    </header>
  );
}
