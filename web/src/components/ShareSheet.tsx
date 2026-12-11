import { Send } from 'lucide-react';
import { useState } from 'react';
import type { FriendDTO } from '../../../shared/types';
import { api } from '../lib/api';
import { useGet } from '../lib/data';
import { toast } from '../lib/toast';
import { Sheet } from './Sheet';
import { Empty } from './ui';

/** Sends a car or a saved search to someone else in the app. */
export function ShareSheet({ open, onClose, path, what }: { open: boolean; onClose: () => void; path: string; what: string }) {
  const friends = useGet<FriendDTO[]>(open ? '/api/friends' : null);
  const [to, setTo] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (to === null) return;
    setBusy(true);
    try {
      await api('POST', path, { to, note });
      toast(`📨 Poslato! Stiže mu u aplikaciju i na mejl.`, 'good');
      setNote('');
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Nije uspelo.', 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Pošalji ${what}`}
      footer={
        friends.data?.length ? (
          <button type="button" className="btn-primary w-full" disabled={to === null || busy} onClick={send}>
            <Send size={18} /> Pošalji
          </button>
        ) : undefined
      }
    >
      {friends.data && !friends.data.length ? (
        <Empty emoji="🫥" title="Još nema drugara ovde">
          Admin može da pozove drugare sa strane Admin.
        </Empty>
      ) : (
        <>
          <span className="label">Kome</span>
          <div className="flex flex-wrap gap-2">
            {(friends.data ?? []).map((f) => (
              <button key={f.id} type="button" aria-pressed={to === f.id} className={`chip ${to === f.id ? 'chip-on' : ''}`} onClick={() => setTo(f.id)}>
                {f.name}
              </button>
            ))}
          </div>
          <label className="label mt-4" htmlFor="share-note">
            Poruka (nije obavezno)
          </label>
          <input id="share-note" className="field" maxLength={200} placeholder="Vidi ovo, deluje fer 👀" value={note} onChange={(e) => setNote(e.target.value)} />
        </>
      )}
    </Sheet>
  );
}
