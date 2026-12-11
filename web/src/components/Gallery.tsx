import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { photoUrl } from '../../../shared/format';
import { Photo } from './Photo';

/** Finger travel before a touch counts as a horizontal swipe (or gives way to scrolling the page). */
const SLOP = 8;
/** A swipe moves one photo when dragged this share of the width, or flicked at least this fast (px/ms). */
const DISTANCE = 0.2;
const FLICK = 0.3;
/** Trackpad: horizontal wheel travel that moves one photo; the rest of the gesture (and its inertia) is ignored. */
const WHEEL_STEP = 40;
const WHEEL_QUIET_MS = 200;
const EASE = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';

interface Drag {
  pointer: number;
  x: number;
  y: number;
  dx: number;
  dragging: boolean;
  /** Recent positions, for the flick speed on release. */
  samples: { x: number; t: number }[];
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Steps between two photos going round the loop: the photo before the first one is the last one. */
const loopDistance = (a: number, b: number, count: number) => Math.min(Math.abs(a - b), count - Math.abs(a - b));

/**
 * A horizontal strip of slides, one per width, moved with a transform rather than native scrolling: the browser keeps
 * vertical page scrolling (`touch-action: pan-y`), while a horizontal swipe follows the finger and, on release, moves
 * exactly one photo however hard it was (no momentum flinging past several photos and being pulled back).
 *
 * It goes round: past the last photo comes the first one and before the first the last. The track has a copy of the
 * last photo in front and of the first one at the end (`slides`); moving past an end slides onto the copy, then jumps
 * unseen to the real photo.
 */
function useStrip(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  const drag = useRef<Drag | null>(null);
  /** A swipe just ended: the click the browser may send after it shouldn't open the photo. */
  const swiped = useRef(false);
  /** Finishes a move onto a copy (the jump to the real photo); run early if anything moves the strip before then. */
  const pendingJump = useRef<(() => void) | null>(null);
  const loop = count > 1;
  /** Photo index → slide position in the track (the copy of the last photo comes first). */
  const slot = useCallback((i: number) => (loop ? i + 1 : i), [loop]);
  const all = Array.from({ length: count }, (_, i) => ({ i, copy: false }));
  const slides = loop ? [{ i: count - 1, copy: true }, ...all, { i: 0, copy: true }] : all;

  const place = useCallback((position: number, offsetPx: number, animate: boolean) => {
    const el = track.current;
    if (!el) return;
    el.style.transition = animate && !reducedMotion() ? EASE : 'none';
    el.style.transform = `translate3d(calc(${-position * 100}% + ${offsetPx}px), 0, 0)`;
  }, []);

  const goTo = useCallback(
    (i: number, smooth = true) => {
      pendingJump.current?.();
      if (!count) return;
      if (!loop) {
        indexRef.current = 0;
        setIndex(0);
        place(0, 0, false);
        return;
      }
      const target = Math.min(count, Math.max(-1, i));
      const next = (target + count) % count;
      indexRef.current = next;
      setIndex(next);
      if (target === next || !smooth || reducedMotion()) {
        place(slot(next), 0, smooth);
        return;
      }
      place(slot(target), 0, true);
      const el = track.current;
      const jump = () => {
        el?.removeEventListener('transitionend', onEnd);
        clearTimeout(timer);
        pendingJump.current = null;
        place(slot(next), 0, false);
      };
      const onEnd = (e: TransitionEvent) => e.target === el && e.propertyName === 'transform' && jump();
      el?.addEventListener('transitionend', onEnd);
      const timer = setTimeout(jump, 600);
      pendingJump.current = jump;
    },
    [count, loop, place, slot],
  );

  // A new set of photos (another listing, fewer of them): stay within them, in place before the first paint.
  useLayoutEffect(() => {
    goTo(Math.min(indexRef.current, Math.max(0, count - 1)), false);
  }, [count, goTo]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !e.isPrimary || drag.current) return;
    pendingJump.current?.();
    swiped.current = false;
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dragging: false, samples: [{ x: e.clientX, t: e.timeStamp }] };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.dragging) {
      if (Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy)) {
        d.dragging = true;
        // Only now: capturing on pointerdown would send a plain tap's click to the strip instead of the photo.
        ref.current?.setPointerCapture(e.pointerId);
      } else {
        if (Math.abs(dy) > SLOP) drag.current = null;
        return;
      }
    }
    const i = indexRef.current;
    // A single photo has nowhere to go: resistance.
    d.dx = loop ? dx : dx / 3;
    d.samples.push({ x: e.clientX, t: e.timeStamp });
    while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > 100) d.samples.shift();
    place(slot(i), d.dx, false);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    if (!d.dragging) return;
    swiped.current = true;
    const first = d.samples[0]!;
    const speed = (e.clientX - first.x) / Math.max(1, e.timeStamp - first.t);
    const width = ref.current?.clientWidth || 1;
    let step = 0;
    if (d.dx < -width * DISTANCE || (d.dx < 0 && speed < -FLICK)) step = 1;
    else if (d.dx > width * DISTANCE || (d.dx > 0 && speed > FLICK)) step = -1;
    goTo(indexRef.current + step);
  };

  // The browser took the gesture over (e.g. the page started scrolling): back to the photo.
  const onPointerCancel = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    if (d.dragging) goTo(indexRef.current);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (!swiped.current) return;
    swiped.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  // Trackpads swipe sideways with wheel events: one photo per gesture. And once a touch is a swipe, its touchmoves are
  // cancelled: otherwise Chrome starts an (invisible) fling and swallows the next tap, e.g. opening the photo.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let travel = 0;
    let used = false;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const onTouchMove = (e: TouchEvent) => {
      if (drag.current?.dragging && e.cancelable) e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(() => {
        travel = 0;
        used = false;
      }, WHEEL_QUIET_MS);
      if (used) return;
      travel += e.deltaX;
      if (Math.abs(travel) >= WHEEL_STEP) {
        used = true;
        goTo(indexRef.current + Math.sign(travel));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', onTouchMove);
      if (quiet) clearTimeout(quiet);
    };
  }, [goTo]);

  const bind = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture };
  return { ref, track, index, goTo, bind, slides };
}

/** The strip's window: horizontal swipes are ours, vertical scrolling and pinch zoom stay with the browser. */
const viewport = 'overflow-clip select-none [touch-action:pan-y_pinch-zoom]';

const arrow =
  'absolute top-1/2 z-10 hidden size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/75 [@media(hover:hover)]:flex';

/** Full-screen photos: the page behind can't scroll, arrows/Escape work right away, the counter follows. */
function Viewer({ images, start, onClose }: { images: string[]; start: number; onClose: (index: number) => void }) {
  const strip = useStrip(images.length);
  const dialog = useRef<HTMLDivElement>(null);
  const indexRef = useRef(start);
  indexRef.current = strip.index;

  useLayoutEffect(() => {
    strip.goTo(start, false);
    dialog.current?.focus({ preventScroll: true });
    // Lock the page behind (this also removes its scrollbar on desktop).
    const html = document.documentElement;
    const prev = [html.style.overflow, document.body.style.overflow];
    html.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      html.style.overflow = prev[0]!;
      document.body.style.overflow = prev[1]!;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose(indexRef.current);
      else if (e.key === 'ArrowRight') strip.goTo(indexRef.current + 1);
      else if (e.key === 'ArrowLeft') strip.goTo(indexRef.current - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, strip]);

  return createPortal(
    <div ref={dialog} tabIndex={-1} className="fixed inset-0 z-[80] flex flex-col bg-black outline-none" role="dialog" aria-modal="true" aria-label="Slike">
      <div className="flex items-center justify-between p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] text-white">
        <span className="text-sm font-semibold tabular-nums" aria-live="polite">
          {strip.index + 1} / {images.length}
        </span>
        <button type="button" className="flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-bold ring-1 ring-white/40" onClick={() => onClose(strip.index)}>
          <X size={16} /> Zatvori
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={strip.ref} {...strip.bind} className={`${viewport} h-full`}>
          <div ref={strip.track} className="flex h-full will-change-transform">
            {strip.slides.map(({ i, copy }, position) => (
              <div key={position} aria-hidden={copy || undefined} className="flex h-full w-full shrink-0 items-center justify-center">
                <img
                  src={photoUrl(images[i]!, '1920x1080')}
                  referrerPolicy="no-referrer"
                  alt={copy ? '' : `Slika ${i + 1} od ${images.length}`}
                  loading={loopDistance(i, strip.index, images.length) <= 1 || loopDistance(i, start, images.length) <= 1 ? 'eager' : 'lazy'}
                  draggable={false}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            ))}
          </div>
        </div>
        {images.length > 1 && (
          <>
            <button type="button" aria-label="Prethodna slika" className={`${arrow} left-3`} onClick={() => strip.goTo(strip.index - 1)}>
              <ChevronLeft size={24} />
            </button>
            <button type="button" aria-label="Sledeća slika" className={`${arrow} right-3`} onClick={() => strip.goTo(strip.index + 1)}>
              <ChevronRight size={24} />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function Gallery({ images, title }: { images: string[]; title: string }) {
  const strip = useStrip(images.length);
  const [full, setFull] = useState<number | null>(null);
  if (!images.length) return <Photo src={null} size="800x600" className="aspect-[4/3] w-full" />;
  return (
    <div className="relative">
      <div ref={strip.ref} {...strip.bind} className={viewport}>
        <div ref={strip.track} className="flex will-change-transform">
          {strip.slides.map(({ i, copy }, position) => (
            <button
              key={position}
              type="button"
              tabIndex={!copy && i === strip.index ? 0 : -1}
              aria-hidden={copy || undefined}
              className="w-full shrink-0"
              onClick={() => setFull(i)}
              aria-label={`Slika ${i + 1} od ${images.length}, otvori preko celog ekrana`}
            >
              <Photo src={images[i]!} size="800x600" alt={i === 0 && !copy ? title : ''} eager={loopDistance(i, strip.index, images.length) <= 1} className="aspect-[4/3] w-full" />
            </button>
          ))}
        </div>
      </div>
      {images.length > 1 && (
        <>
          <button type="button" aria-label="Prethodna slika" className={`${arrow} left-3`} onClick={() => strip.goTo(strip.index - 1)}>
            <ChevronLeft size={22} />
          </button>
          <button type="button" aria-label="Sledeća slika" className={`${arrow} right-3`} onClick={() => strip.goTo(strip.index + 1)}>
            <ChevronRight size={22} />
          </button>
        </>
      )}
      <span className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white tabular-nums">
        {strip.index + 1} / {images.length}
      </span>
      {full !== null && (
        <Viewer
          images={images}
          start={full}
          onClose={(i) => {
            setFull(null);
            // Back on the page at the photo last looked at.
            requestAnimationFrame(() => strip.goTo(i, false));
          }}
        />
      )}
    </div>
  );
}
