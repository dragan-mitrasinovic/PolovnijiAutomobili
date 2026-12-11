import { useTheme } from '../lib/theme';

export function ThemeToggle() {
  const [dark, toggle] = useTheme();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Tamna tema"
      title={dark ? 'Prebaci na svetlu temu' : 'Prebaci na tamnu temu'}
      onClick={toggle}
      className="flex h-9 w-16 shrink-0 items-center rounded-full bg-surface-2 p-1 ring-1 ring-border transition-colors"
    >
      <span
        aria-hidden
        className={`flex size-7 items-center justify-center rounded-full bg-white text-[15px] shadow-sm transition-transform duration-300 dark:bg-white/15 ${dark ? 'translate-x-7' : 'translate-x-0'}`}
      >
        {dark ? '🌙' : '☀️'}
      </span>
    </button>
  );
}
