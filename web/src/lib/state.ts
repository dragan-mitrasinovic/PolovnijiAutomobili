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

export const searchState = createStore<SearchState>({ filters: DEFAULT_FILTERS, sort: 'newest' }, 'search', validSearch);

export interface EditState extends SearchState {
  id: number;
  name: string;
  before: SearchState;
}

export const editState = createStore<EditState | null>(null, 'edit', (e) =>
  e && Number.isInteger(e.id) && typeof e.name === 'string' ? { id: e.id, name: e.name, ...validSearch(e), before: validSearch(e.before) } : null,
);

export function startEdit({ id, name, filters, sort }: Omit<EditState, 'before'>): void {
  // Switching edits must still restore the original search.
  const before = editState.get()?.before ?? searchState.get();
  editState.set({ id, name, filters, sort, before });
  searchState.set({ filters, sort });
}

export function endEdit(): void {
  const edit = editState.get();
  if (!edit) return;
  editState.set(null);
  searchState.set(edit.before);
}

function restoreMarketFilters(value: unknown): Filters {
  // Older clients stored a single brand and model instead of a list.
  if (value && typeof value === 'object' && 'brand' in value && typeof value.brand === 'string' && !('cars' in value)) {
    const model = 'model' in value && typeof value.model === 'string' ? value.model : '';
    return normalizeFilters(value.brand ? { cars: [{ brand: value.brand, models: model ? [model] : [] }] } : {});
  }
  return toMarketFilters(normalizeFilters(value));
}

export const marketState = createStore<Filters>(DEFAULT_FILTERS, 'market', restoreMarketFilters);

export function setMarketFilters(filters: Filters): void {
  marketState.set(toMarketFilters(normalizeFilters(filters)));
}

export function openMarket(filters: Filters): void {
  setMarketFilters(filters);
  navigate('/trziste');
}

export const MAX_COMPARE = 4;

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
export const unseenState = createStore(0);
export const freshState = createStore(0);
export const updateState = createStore<string | null>(null);
export const collectorPausedState = createStore(false);
