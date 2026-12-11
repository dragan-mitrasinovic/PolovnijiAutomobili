import { useSyncExternalStore } from "react";

/** Tailwind's `lg` breakpoint: desktop layouts start here, below it the app is the phone layout. */
const WIDE = "(min-width: 64rem)";

const subscribe = (onChange: () => void) => {
  const q = window.matchMedia(WIDE);
  q.addEventListener("change", onChange);
  return () => q.removeEventListener("change", onChange);
};

export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
}
