import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from '../lib/toast';

const QUOTES = [
  'Yugo 45, 1988. · prvi vlasnik · garažiran · 500 € · zamena za bicikl 🚲',
  'Yugo 45: 0–100 km/h za „ima vremena“. Cena po dogovoru 😅',
  'Yugo 45 · registrovan do sledećeg kvara · ozbiljni kupci 🙏',
];

/** The app's name; tap it seven times for a surprise. */
export function Logo() {
  const taps = useRef<number[]>([]);
  const [driving, setDriving] = useState(0);
  const onTap = () => {
    const now = Date.now();
    taps.current = [...taps.current.filter((t) => now - t < 2500), now];
    if (taps.current.length >= 7) {
      taps.current = [];
      setDriving((d) => d + 1);
      toast(QUOTES[Math.floor(Math.random() * QUOTES.length)]!);
    }
  };
  return (
    <>
      <button type="button" onClick={onTap} className="flex min-w-0 items-center gap-2 text-left" aria-label="PolovnijiAutomobili">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-xl shadow-sm" aria-hidden>
          🚗
        </span>
        <span className="truncate text-[17px] leading-tight font-extrabold tracking-tight text-text">
          Polovniji<span className="text-accent-text">Automobili</span>
        </span>
      </button>
      {driving > 0 &&
        createPortal(
          <div key={driving} className="pointer-events-none fixed bottom-24 left-0 z-[95] animate-drive text-6xl" onAnimationEnd={() => setDriving(0)} aria-hidden>
            <span className="inline-block -scale-x-100">🚙</span>
            <span className="ml-1 align-middle text-2xl">💨</span>
          </div>,
          document.body,
        )}
    </>
  );
}
