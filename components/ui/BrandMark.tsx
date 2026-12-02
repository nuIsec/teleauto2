'use client';

import Image from 'next/image';
import brandEmblem from '@/src/assets/images/brand_emblem_mark_1796229717060.jpg';

export function BrandMark({
  name = 'TeleBridge',
  logoUrl,
}: {
  name?: string;
  logoUrl?: string;
}) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <span className="relative h-7 w-7 overflow-hidden rounded-lg border border-white/10 bg-zinc-900">
        {logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={logoUrl}
            alt={name}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        ) : (
          <Image
            src={brandEmblem}
            alt={name}
            fill
            sizes="28px"
            referrerPolicy="no-referrer"
            className="object-cover"
          />
        )}
      </span>
      <span className="font-display text-base font-semibold tracking-tight text-white">
        {name}
      </span>
    </span>
  );
}
