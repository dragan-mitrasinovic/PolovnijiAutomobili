import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { photoUrl } from '../../../shared/format';
import { prefersReducedMotion } from '../lib/media';
import { Photo } from './Photo';

const DRAG_THRESHOLD_PX = 8;
const SWIPE_FRACTION = 0.2;
const FLICK_PX_PER_MS = 0.3;
const WHEEL_STEP_PX = 40;
const WHEEL_QUIET_MS = 200;
const EASE = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';

interface Drag {
  pointer: number;
  x: number;
  y: number;
  dx: number;
  dragging: boolean;
  samples: { x: number; t: number }[];
}

function loopDistance(a: number, b: number, count: number): number {
  const distance = Math.abs(a - b);
  return Math.min(distance, count - distance);
}

function useStrip(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const pendingJump = useRef<(() => void) | null>(null);
  // Animate onto a copy at either end, then jump to the real slide without a transition.
  const loop = count > 1;
  const slot = useCallback((i: number) => (loop ? i + 1 : i), [loop]);
  const all = Array.from({ length: count }, (_, i) => ({ i, copy: false }));
  const slides = loop ? [{ i: count - 1, copy: true }, ...all, { i: 0, copy: true }] : all;

  const place = useCallback((position: number, offsetPx: number, animate: boolean) => {
    const el = track.current;
    if (!el) return;
    el.style.transition = animate && !prefersReducedMotion() ? EASE : 'none';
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
      if (target === next || !smooth || prefersReducedMotion()) {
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

  useLayoutEffect(() => {
    goTo(Math.min(indexRef.current, Math.max(0, count - 1)), false);
  }, [count, goTo]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !e.isPrimary || drag.current) return;
    pendingJump.current?.();
    suppressClick.current = false;
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dragging: false, samples: [{ x: e.clientX, t: e.timeStamp }] };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const gesture = drag.current;
    if (!gesture || e.pointerId !== gesture.pointer) return;
    const dx = e.clientX - gesture.x;
    const dy = e.clientY - gesture.y;
    if (!gesture.dragging) {
      if (Math.abs(dx) > DRAG_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
        gesture.dragging = true;
        // Capturing on pointerdown would steal taps from the photo button.
        ref.current?.setPointerCapture(e.pointerId);
      } else {
        if (Math.abs(dy) > DRAG_THRESHOLD_PX) drag.current = null;
        return;
      }
    }
    gesture.dx = loop ? dx : dx / 3;
    const { samples } = gesture;
    samples.push({ x: e.clientX, t: e.timeStamp });
    while (samples.length > 2 && e.timeStamp - samples[0]!.t > 100) samples.shift();
    place(slot(indexRef.current), gesture.dx, false);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const gesture = drag.current;
    if (!gesture || e.pointerId !== gesture.pointer) return;
    drag.current = null;
    if (!gesture.dragging) return;
    suppressClick.current = true;
    const first = gesture.samples[0]!;
    const speed = (e.clientX - first.x) / Math.max(1, e.timeStamp - first.t);
    const distance = (ref.current?.clientWidth || 1) * SWIPE_FRACTION;
    let step = 0;
    if (gesture.dx < -distance || (gesture.dx < 0 && speed < -FLICK_PX_PER_MS)) step = 1;
    else if (gesture.dx > distance || (gesture.dx > 0 && speed > FLICK_PX_PER_MS)) step = -1;
    goTo(indexRef.current + step);
  };

  const onPointerCancel = (e: React.PointerEvent) => {
    const gesture = drag.current;
    if (!gesture || e.pointerId !== gesture.pointer) return;
    drag.current = null;
    if (gesture.dragging) goTo(indexRef.current);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let travel = 0;
    let used = false;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    const onTouchMove = (e: TouchEvent) => {
      // Chrome's inertial scroll would swallow the next tap after a swipe.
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
      if (Math.abs(travel) >= WHEEL_STEP_PX) {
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

const viewport = 'overflow-clip select-none [touch-action:pan-y_pinch-zoom]';

const arrow =
  'absolute top-1/2 z-10 hidden size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/75 [@media(hover:hover)]:flex';

function GalleryArrows({ index, goTo, size }: { index: number; goTo: (index: number) => void; size: number }) {
  return (
    <>
      <button type="button" aria-label="Prethodna slika" className={`${arrow} left-3`} onClick={() => goTo(index - 1)}>
        <ChevronLeft size={size} />
      </button>
      <button type="button" aria-label="Sledeća slika" className={`${arrow} right-3`} onClick={() => goTo(index + 1)}>
        <ChevronRight size={size} />
      </button>
    </>
  );
}

function Viewer({ images, start, onClose }: { images: string[]; start: number; onClose: (index: number) => void }) {
  const strip = useStrip(images.length);
  const dialog = useRef<HTMLDivElement>(null);
  const indexRef = useRef(start);
  indexRef.current = strip.index;

  useLayoutEffect(() => {
    strip.goTo(start, false);
    dialog.current?.focus({ preventScroll: true });
    const html = document.documentElement;
    const rootOverflow = html.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    html.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      html.style.overflow = rootOverflow;
      document.body.style.overflow = bodyOverflow;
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
        {images.length > 1 && <GalleryArrows index={strip.index} goTo={strip.goTo} size={24} />}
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
      {images.length > 1 && <GalleryArrows index={strip.index} goTo={strip.goTo} size={22} />}
      <span className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white tabular-nums">
        {strip.index + 1} / {images.length}
      </span>
      {full !== null && (
        <Viewer
          images={images}
          start={full}
          onClose={(i) => {
            setFull(null);
            requestAnimationFrame(() => strip.goTo(i, false));
          }}
        />
      )}
    </div>
  );
}
