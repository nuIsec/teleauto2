'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { motion } from 'motion/react';
import {
  ChevronDown,
  LogOut,
  Menu,
  Shield,
  User as UserIcon,
  X,
} from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import type { AuthUser } from './types';

export interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function DashShell({
  title,
  logoUrl,
  breadcrumb,
  navItems,
  activeNav,
  onSelectNav,
  user,
  onLogout,
  switcherHref,
  switcherLabel,
  children,
}: {
  title: string;
  logoUrl?: string;
  breadcrumb: string;
  navItems: NavItem[];
  activeNav: string;
  onSelectNav: (id: string) => void;
  user: AuthUser;
  onLogout: () => void;
  switcherHref?: string;
  switcherLabel?: string;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex h-16 items-center border-b border-zinc-200 px-5 dark:border-white/[0.08]">
          <Link href="/" className="whitespace-nowrap">
            <BrandMark name={title} logoUrl={logoUrl} />
          </Link>
        </div>

        <nav aria-label="Workspace navigation" className="space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectNav(item.id);
                  setMobileOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-600/15 dark:text-white dark:border-blue-500/30'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 border border-transparent dark:text-zinc-400 dark:hover:bg-white/[0.04] dark:hover:text-zinc-100'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-zinc-200 p-3 space-y-2 dark:border-white/[0.08]">
        {switcherHref && switcherLabel && (
          <Link
            href={switcherHref}
            className="flex w-full items-center gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-white/[0.08] dark:bg-[#16161B] dark:text-zinc-200 dark:hover:bg-white/[0.08]"
          >
            <Shield className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="truncate">{switcherLabel}</span>
          </Link>
        )}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 dark:border-white/[0.06] dark:bg-[#0D0D10]">
          <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-200">
            {user.name}
          </p>
          <p className="truncate text-[11px] text-zinc-500">{user.email}</p>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#F8FAFC] text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-[268px] shrink-0 border-r border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#0C0C0F] lg:block">
        <div className="sticky top-0 h-screen overflow-y-auto">
          {renderSidebarContent()}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 bg-black/50 backdrop-blur-sm dark:bg-black/70"
          />
          <aside className="relative z-10 w-72 border-r border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#0C0C0F]">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-4 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-zinc-200 bg-[#F8FAFC]/90 px-4 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#09090B]/90 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg border border-zinc-200 p-2 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="truncate text-sm font-medium text-zinc-600 dark:text-zinc-300">
              {breadcrumb}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <ThemeToggle />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-2.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 shadow-xs transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-[#111114] dark:text-zinc-200 dark:shadow-none dark:hover:bg-[#18181D] whitespace-nowrap shrink-0"
                >
                  <UserIcon className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
                  <span className="max-w-[140px] truncate">{user.name}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-500" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-56 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-white/10 dark:bg-[#141418]"
                >
                  <div className="border-b border-zinc-200 px-2.5 py-2 dark:border-white/[0.08]">
                    <p className="truncate text-xs font-medium text-zinc-950 dark:text-white">
                      {user.name}
                    </p>
                    <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                      {user.email}
                    </p>
                  </div>
                  {switcherHref && switcherLabel && (
                    <DropdownMenu.Item asChild>
                      <Link
                        href={switcherHref}
                        className="mt-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-zinc-800 outline-none hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/[0.06]"
                      >
                        <Shield className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        <span>{switcherLabel}</span>
                      </Link>
                    </DropdownMenu.Item>
                  )}
                  <DropdownMenu.Item
                    onSelect={onLogout}
                    className="mt-1 flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-rose-600 outline-none hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8">
          <motion.div
            key={activeNav}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="mx-auto max-w-6xl"
          >
            {children}
          </motion.div>
        </main>
      </div>
    </div>
  );
}
