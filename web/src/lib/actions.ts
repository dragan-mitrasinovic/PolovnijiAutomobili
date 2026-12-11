import confetti from 'canvas-confetti';
import { api } from './api';
import { invalidate } from './data';
import { toast } from './toast';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function celebrate(origin?: { x: number; y: number }): void {
  if (reducedMotion()) return;
  void confetti({ particleCount: 70, spread: 70, startVelocity: 32, origin: origin ?? { x: 0.5, y: 0.7 }, colors: ['#2f4fd8', '#f2a516', '#1f9d6f', '#7b90ff'], disableForReducedMotion: true });
}

export async function setFavorite(id: number, on: boolean): Promise<boolean> {
  try {
    await api('POST', `/api/listings/${id}/favorite`, { on });
    invalidate('/api/favorites');
    toast(on ? '⭐ Dodato u omiljene. Javljamo ti svaku promenu cene.' : 'Uklonjeno iz omiljenih.', on ? 'good' : 'info');
    return on;
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    return !on;
  }
}

export async function setHidden(id: number, on: boolean): Promise<boolean> {
  try {
    await api('POST', `/api/listings/${id}/hide`, { on });
    invalidate('/api/listings');
    invalidate('/api/hidden');
    toast(on ? '🙈 Sakriveno. Nećeš ga više videti (ni kad ga ponovo oglase).' : 'Ponovo vidljivo.');
    return on;
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    return !on;
  }
}
