import { DEFAULT_FILTERS, type Filters, type Sort, SORT_KEYS, normalizeFilters, toMarketFilters } from '../../../shared/filters';
import type { MeDTO, PublicConfigDTO } from '../../../shared/types';
import { navigate } from './router';
import { createStore } from './store';

export interface SearchState {
  filters: Filters;
  sort: Sort;
}

const validSearch = (s: Partial<SearchState> | undefined): SearchState => ({
  filters: normalizeFilters(s?.filters),
  sort: s?.sort && SORT_KEYS.includes(s.sort) ? s.sort : 'newest',
});

/** The search screen's filters and sort, remembered on this device. */
export const searchState = createStore<SearchState>({ filters: DEFAULT_FILTERS, sort: 'newest' }, 'search', (s) => validSearch(s));

export interface EditState {
  /** The saved search being edited, as it was saved. */
  id: number;
  name: string;
  filters: Filters;
  sort: Sort;
  /** The search screen before editing started, restored when it ends. */
  before: SearchState;
}

/** A saved search whose filters are being changed on the search screen (survives a reload). */
export const editState = createStore<EditState | null>(null, 'edit', (e) =>
  e && Number.isInteger(e.id) && typeof e.name === 'string' ? { id: e.id, name: e.name, ...validSearch(e), before: validSearch(e.before) } : null,
);

/** Opens a saved search on the search screen for editing its filters and sort. */
export function startEdit(s: { id: number; name: string; filters: Filters; sort: Sort }): void {
  const current = editState.get();
  editState.set({ id: s.id, name: s.name, filters: s.filters, sort: s.sort, before: current ? current.before : searchState.get() });
  searchState.set({ filters: s.filters, sort: s.sort });
}

/** Leaves edit mode and puts the search screen back as it was. */
export function endEdit(): void {
  const e = editState.get();
  if (!e) return;
  editState.set(null);
  searchState.set(e.before);
}

export const MAX_COMPARE = 4;

/** The market screen's filters, remembered on this device (an older version kept just a brand and model). */
export const marketState = createStore<Filters>(DEFAULT_FILTERS, 'market', (v) => {
  const old = v as unknown as { brand?: unknown; model?: unknown } | null;
  if (old && typeof old.brand === 'string' && !('cars' in old)) {
    return normalizeFilters(old.brand ? { cars: [{ brand: old.brand, models: typeof old.model === 'string' && old.model ? [old.model] : [] }] } : {});
  }
  return toMarketFilters(normalizeFilters(v));
});

/** Sets the market screen's filters, cleaned up the way the server returns them. */
export function setMarketFilters(filters: Filters): void {
  marketState.set(toMarketFilters(normalizeFilters(filters)));
}

/** Opens the market view for a set of filters (e.g. a search or a saved search). */
export function openMarket(filters: Filters): void {
  setMarketFilters(filters);
  navigate('/trziste');
}

/** Listing ids picked for side-by-side comparison. */
export const compareState = createStore<number[]>([], 'compare', (ids) =>
  Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id)).slice(0, MAX_COMPARE) : [],
);

export function toggleCompare(id: number): 'added' | 'removed' | 'full' {
  const ids = compareState.get();
  if (ids.includes(id)) {
    compareState.set(ids.filter((x) => x !== id));
    return 'removed';
  }
  if (ids.length >= MAX_COMPARE) return 'full';
  compareState.set([...ids, id]);
  return 'added';
}

export const meState = createStore<MeDTO | null>(null);
export const configState = createStore<PublicConfigDTO | null>(null);
/** Unread inbox items (from the live stream). */
export const unseenState = createStore(0);
/** New cars since the search results were loaded (from the live stream). */
export const freshState = createStore(0);
/** The server runs a newer version than this page. */
export const updateState = createStore<string | null>(null);
/** The admin paused collecting (e.g. while PA refuses the server): new cars and price changes don't come in. */
export const collectorPausedState = createStore(false);
