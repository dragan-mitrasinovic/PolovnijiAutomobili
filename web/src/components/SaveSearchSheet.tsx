import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Filters, type Sort, describeFilters, suggestName } from '../../../shared/filters';
import type { SavedSearchDTO } from '../../../shared/types';
import { api } from '../lib/api';
import { celebrate } from '../lib/actions';
import { invalidate } from '../lib/data';
import { searchesChanged } from '../lib/feed';
import { toast } from '../lib/toast';
import { Sheet } from './Sheet';
import { Toggle } from './ui';

export function SaveSearchSheet({ open, onClose, filters, sort }: { open: boolean; onClose: () => void; filters: Filters; sort: Sort }) {
  const [name, setName] = useState('');
  const [alerts, setAlerts] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName(suggestName(filters));
  }, [open, filters]);
  const save = async () => {
    setBusy(true);
    try {
      await api<SavedSearchDTO>('POST', '/api/searches', { name, filters, sort, alerts });
      invalidate('/api/searches');
      searchesChanged();
      celebrate();
      toast(alerts ? '🔔 Sačuvano! Javljamo ti čim se pojavi nov auto.' : 'Sačuvano.', 'good');
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    } finally {
      setBusy(false);
    }
  };
  const chips = describeFilters(filters);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Sačuvaj pretragu"
      footer={
        <button type="button" className="btn-primary w-full" disabled={busy} onClick={save}>
          <BellRing size={18} /> Sačuvaj
        </button>
      }
    >
      <label className="label" htmlFor="search-name">
        Naziv
      </label>
      <input id="search-name" className="field" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {chips.length ? chips.map((c) => <span key={c} className="chip text-xs">{c}</span>) : <span className="text-sm text-text-muted">Bez filtera: svi automobili (to će biti dosta mejlova 😅)</span>}
      </div>
      <div className="mt-3">
        <Toggle
          label="Obaveštenja na mejl"
          hint="Nov oglas, pojeftinjenje ili ponovno oglašavanje. Šalje samo ono što se pojavi od sad."
          checked={alerts}
          onChange={setAlerts}
        />
      </div>
    </Sheet>
  );
}
