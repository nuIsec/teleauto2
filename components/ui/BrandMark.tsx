'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import defaultFullLogo from '@/src/assets/images/telebridge_full_logo_1796316232193.jpg';

export function BrandMark({
  name = 'TeleBridge',
  logoUrl,
}: {
  name?: string;
  logoUrl?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const customSrc = logoUrl?.trim();
  const customFailed = Boolean(customSrc && failedSrc === customSrc);

  if (customSrc && !customFailed) {
    return (
      <span className="inline-flex h-9 items-center whitespace-nowrap shrink-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={customSrc}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(customSrc)}
          className="h-9 w-auto max-w-[200px] rounded-md object-contain"
        />
      </span>
    );
  }

  return (
    <span className="relative inline-block h-9 w-[160px] overflow-hidden rounded-lg bg-[#09090B] ring-1 ring-zinc-900/10 dark:bg-transparent dark:ring-0 whitespace-nowrap shrink-0">
      <Image
        src={defaultFullLogo}
        alt={name}
        fill
        priority
        sizes="176px"
        referrerPolicy="no-referrer"
        className="object-cover object-center scale-[1.52]"
      />
    </span>
  );
}
