import { AnimatePresence, motion } from 'motion/react';
import { createStore, useStore } from './store';

interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'bad';
}

const toasts = createStore<Toast[]>([]);
let nextId = 1;

export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  const id = nextId++;
  toasts.set((t) => [...t.slice(-2), { id, text, tone }]);
  setTimeout(() => toasts.set((t) => t.filter((x) => x.id !== id)), 3200);
}

export function Toasts() {
  const list = useStore(toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[90] flex flex-col items-center gap-2 px-4" aria-live="polite">
      <AnimatePresence>
        {list.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: -16, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10 }}
            className={`pointer-events-auto max-w-sm rounded-2xl px-4 py-2.5 text-sm font-semibold shadow-lg ring-1 ${
              t.tone === 'bad' ? 'bg-bad-tint text-bad-text ring-bad/30' : t.tone === 'good' ? 'bg-good-tint text-good-text ring-good/30' : 'bg-surface text-text ring-border'
            }`}
          >
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
