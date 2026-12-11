import { MapPin, Repeat2, Star } from 'lucide-react';
import { formatPrice, percentChange, shortGearbox } from '../../../shared/format';
import type { ListingCard as Card } from '../../../shared/types';
import { Link } from '../lib/router';
import { ago, days } from '../lib/time';
import { Photo } from './Photo';

export function PriceBlock({ card, big = false }: { card: Pick<Card, 'price' | 'firstPrice' | 'currency'>; big?: boolean }) {
  const drop = card.firstPrice !== null && card.price !== null ? percentChange(card.firstPrice, card.price) : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className={`font-extrabold tracking-tight text-text ${big ? 'text-3xl' : 'text-lg'}`}>{formatPrice(card.price, card.currency)}</span>
      {card.firstPrice !== null && drop !== null && drop !== 0 && (
        <>
          <span className={`text-text-muted line-through ${big ? 'text-base' : 'text-xs'}`}>{formatPrice(card.firstPrice, card.currency)}</span>
          <span
            className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${drop < 0 ? 'bg-good-tint text-good-text' : 'bg-bad-tint text-bad-text'}`}
            title={drop < 0 ? 'Pojeftinio od prve objave' : 'Poskupeo od prve objave'}
          >
            {drop < 0 ? '↓' : '↑'} {Math.abs(drop)}%
          </span>
        </>
      )}
    </div>
  );
}

/** One car in a list: photo, price (with its change since first seen), key specs, place and age. */
export function ListingCard({ card, onFavorite, extra }: { card: Card; onFavorite?: (card: Card) => void; extra?: React.ReactNode }) {
  const repostDays = card.reposts > 0 && card.vehicleSince ? days((card.publishedAt ?? 0) - card.vehicleSince) : null;
  const spec = [card.year ? `${card.year}.` : null, card.mileage !== null ? `${card.mileage.toLocaleString('sr-Latn-RS')} km` : null, card.fuel, card.powerHp ? `${card.powerHp} KS` : null, shortGearbox(card.gearbox)]
    .filter(Boolean)
    .join(' · ');
  return (
    <article className={`card relative flex gap-3 overflow-hidden p-2.5 ${card.status === 'removed' ? 'opacity-75' : ''}`}>
      <Link href={`/oglas/${card.id}`} className="absolute inset-0 z-0 rounded-2xl" aria-label={card.title} />
      <div className="relative w-[38%] max-w-40 shrink-0">
        <Photo src={card.image} size="370x278" className="aspect-[4/3] w-full rounded-xl" />
        {card.imagesCount > 1 && (
          <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white">{card.imagesCount} 📷</span>
        )}
      </div>
      <div className="pointer-events-none relative z-10 min-w-0 flex-1 py-0.5">
        <h3 className="line-clamp-2 pr-7 text-[15px] leading-snug font-semibold text-text">{card.title}</h3>
        <PriceBlock card={card} />
        <p className="mt-0.5 line-clamp-2 text-[13px] text-text-muted">{spec}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
          {card.city && (
            <span className="inline-flex items-center gap-0.5">
              <MapPin size={12} aria-hidden />
              {card.city}
              {card.distanceKm !== null && card.distanceKm > 0 ? ` · ${card.distanceKm} km` : ''}
            </span>
          )}
          <span>{card.status === 'removed' ? `uklonjen ${ago(card.removedAt)}` : ago(card.publishedAt)}</span>
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {repostDays !== null && (
            <span className="inline-flex items-center gap-1 rounded-md bg-warn-tint px-1.5 py-0.5 text-[11px] font-semibold text-warn-text">
              <Repeat2 size={12} aria-hidden /> ponovo oglašen · prvi put pre {repostDays} d
            </span>
          )}
          {card.status === 'removed' && <span className="rounded-md bg-bad-tint px-1.5 py-0.5 text-[11px] font-semibold text-bad-text">Nije više na PA</span>}
          {card.sellerType === 'dealer' && card.dealerName && <span className="truncate rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-text-muted">🏢 {card.dealerName}</span>}
          {card.hasNote && <span className="rounded-md bg-accent-tint px-1.5 py-0.5 text-[11px] font-semibold text-accent-text">📝 beleška</span>}
        </div>
        {extra}
      </div>
      {onFavorite && (
        <button
          type="button"
          onClick={() => onFavorite(card)}
          aria-pressed={card.favorite}
          aria-label={card.favorite ? 'Ukloni iz omiljenih' : 'Dodaj u omiljene'}
          className="absolute top-1.5 right-1.5 z-20 rounded-full p-2 transition active:scale-90"
        >
          <Star size={20} className={card.favorite ? 'fill-star text-star' : 'text-text-muted'} />
        </button>
      )}
    </article>
  );
}
