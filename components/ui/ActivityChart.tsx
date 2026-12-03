'use client';

import React, { useState } from 'react';
import { motion } from 'motion/react';

export interface ActivitySeriesPoint {
  date: string;
  imports: number;
  invitations: number;
}

export function ActivityChart({ data }: { data: ActivitySeriesPoint[] }) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl border border-zinc-200 bg-white text-sm text-zinc-500 dark:border-white/[0.08] dark:bg-[#111114]">
        No activity recorded in the last 7 days.
      </div>
    );
  }

  const maxVal = Math.max(
    4,
    ...data.map((d) => Math.max(d.imports, d.invitations)),
  );

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            7-Day Workspace Throughput
          </h3>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Validated CSV records imported vs. invite links generated
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-blue-500" />
            Imported IDs
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-emerald-500" />
            Invite Links
          </span>
        </div>
      </div>

      <div className="relative h-48 w-full">
        <div className="flex h-40 items-end justify-between gap-2 border-b border-zinc-200 pb-2 dark:border-white/[0.06]">
          {data.map((point, idx) => {
            const importHeight = Math.max(
              4,
              Math.round((point.imports / maxVal) * 100),
            );
            const inviteHeight = Math.max(
              4,
              Math.round((point.invitations / maxVal) * 100),
            );
            const isHovered = hoveredIndex === idx;

            return (
              <div
                key={point.date}
                onMouseEnter={() => setHoveredIndex(idx)}
                onMouseLeave={() => setHoveredIndex(null)}
                className="relative flex h-full flex-1 items-end justify-center gap-1.5 rounded-lg px-1 transition-colors hover:bg-zinc-100 dark:hover:bg-white/[0.03]"
              >
                {isHovered && (
                  <div className="pointer-events-none absolute -top-11 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] shadow-lg dark:border-white/10 dark:bg-zinc-950">
                    <span className="font-mono-tabular text-zinc-800 dark:text-zinc-300">
                      {point.date}: {point.imports} IDs · {point.invitations} links
                    </span>
                  </div>
                )}
                <motion.div
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.28, delay: idx * 0.03 }}
                  style={{ height: `${importHeight}%`, transformOrigin: 'bottom' }}
                  className="w-3 max-w-[14px] rounded-t-sm bg-blue-500/85"
                />
                <motion.div
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.28, delay: idx * 0.03 + 0.04 }}
                  style={{ height: `${inviteHeight}%`, transformOrigin: 'bottom' }}
                  className="w-3 max-w-[14px] rounded-t-sm bg-emerald-500/85"
                />
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          {data.map((point) => (
            <div
              key={point.date}
              className="flex-1 text-center font-mono-tabular text-[11px] text-zinc-500"
            >
              {point.date}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
