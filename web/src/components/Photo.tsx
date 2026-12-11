import { CarFront } from 'lucide-react';
import { useState } from 'react';
import { type PhotoSize, photoUrl } from '../../../shared/format';

/** A listing photo straight from PA's CDN (no referrer sent). */
export function Photo({ src, size, alt = '', className = '', eager = false }: { src: string | null; size: PhotoSize; alt?: string; className?: string; eager?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <div className={`flex items-center justify-center bg-surface-2 text-text-muted ${className}`} aria-hidden>
        <CarFront size={28} strokeWidth={1.5} />
      </div>
    );
  }
  return (
    <img
      src={photoUrl(src, size)}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={`bg-surface-2 object-cover ${className}`}
    />
  );
}
