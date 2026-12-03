import type { Metadata } from 'next';
import { DM_Sans, JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { ToastProvider } from '@/components/providers/ToastProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';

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

const themeInitScript = `
(function() {
  try {
    var saved = localStorage.getItem('tb-theme');
    var theme = saved === 'light' ? 'light' : 'dark';
    var root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    root.style.colorScheme = theme;
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${displayFont.variable} ${bodyFont.variable} ${monoFont.variable} dark`}
      suppressHydrationWarning
    >
      <body
        className="min-h-screen bg-[#F8FAFC] text-zinc-900 antialiased selection:bg-blue-500/20 selection:text-zinc-950 dark:bg-[#09090B] dark:text-zinc-100 dark:selection:bg-blue-500/30 dark:selection:text-white"
        suppressHydrationWarning
      >
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <ThemeProvider>
          <ToastProvider>{children}</ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
