import type { Metadata } from 'next';
import { DM_Sans, JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { ToastProvider } from '@/components/providers/ToastProvider';

const displayFont = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
});

const bodyFont = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-body',
});

const monoFont = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'TeleBridge — Telegram Community Management Platform',
  description:
    'Production Telegram community management platform for channel inspection, authorized CSV operations, and opt-in invitation workflows.',
  openGraph: {
    title: 'TeleBridge — Telegram Community Management Platform',
    description:
      'Production Telegram community management platform for channel inspection, authorized CSV operations, and opt-in invitation workflows.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'TeleBridge — Telegram Community Management Platform',
    description:
      'Production Telegram community management platform for channel inspection, authorized CSV operations, and opt-in invitation workflows.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${displayFont.variable} ${bodyFont.variable} ${monoFont.variable} dark`}
    >
      <body className="min-h-screen bg-[#09090B] text-zinc-100 antialiased selection:bg-blue-500/30 selection:text-white" suppressHydrationWarning>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
