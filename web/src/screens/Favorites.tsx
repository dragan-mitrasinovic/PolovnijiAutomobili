import { formatPrice, percentChange } from '../../../shared/format';
import type { ListingCard as Card } from '../../../shared/types';
import { ListingCard } from '../components/ListingCard';
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { setFavorite } from '../lib/actions';
import { useGet } from '../lib/data';
import { Link } from '../lib/router';
import { compareState } from '../lib/state';
import { useStore } from '../lib/store';
import { ago } from '../lib/time';

interface Fav {
  listing: Card;
  addedAt: number;
  priceAtAdd: number | null;
}

export function FavoritesScreen() {
  const { data, error, reload, setData } = useGet<Fav[]>('/api/favorites');
  const compare = useStore(compareState);
  const unfavorite = async (card: Card) => {
    const on = await setFavorite(card.id, !card.favorite);
    if (!on) setData((list) => list?.filter((f) => f.listing.vehicleId !== card.vehicleId));
  };
  return (
    <div className="pb-28">
      <PageHeader title="Omiljeni">
        {compare.length > 0 && (
          <Link href="/uporedi" className="chip">
            ⇄ Uporedi ({compare.length})
          </Link>
        )}
      </PageHeader>
      <main className="mx-auto max-w-2xl px-4 pt-3">
        {error && !data ? (
          <ErrorBox message={error} onRetry={reload} />
        ) : !data ? (
          <Spinner />
        ) : !data.length ? (
          <Empty emoji="⭐" title="Još nema omiljenih">
            Dodirni zvezdicu na oglasu. Javljamo ti svaku promenu cene, kad ga skinu i kad ga ponovo oglase.
          </Empty>
        ) : (
          <div className="space-y-2.5">
            {data.map((f) => {
              const diff = f.priceAtAdd !== null && f.listing.price !== null && f.priceAtAdd !== f.listing.price ? percentChange(f.priceAtAdd, f.listing.price) : null;
              return (
                <ListingCard
                  key={f.listing.vehicleId}
                  card={f.listing}
                  onFavorite={unfavorite}
                  extra={
                    <p className="mt-1 text-xs text-text-muted">
                      ⭐ dodat {ago(f.addedAt)}
                      {diff !== null && (
                        <span className={`font-bold ${diff < 0 ? 'text-good-text' : 'text-bad-text'}`}>
                          {' '}
                          · tada {formatPrice(f.priceAtAdd, f.listing.currency)} ({diff > 0 ? '+' : ''}
                          {diff}%)
                        </span>
                      )}
                    </p>
                  }
                />
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
