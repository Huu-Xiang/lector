import type { ReactNode } from 'react';
import type { Viewport } from 'next';
import Script from 'next/script';
import ClientRoot from './ClientRoot';
import './ios.css';
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-native-app="" suppressHydrationWarning>
      <head>
        <Script
          id="native-theme"
          strategy="beforeInteractive"
        >{`try { var t=localStorage.getItem('theme'); if(t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark'); if(window.Capacitor?.isPluginAvailable?.('NativeTabBar')) document.documentElement.setAttribute('data-native-tabbar',''); } catch {}`}</Script>
        <link rel="stylesheet" href="/fonts/fonts.css" />
      </head>
      <body className="flex min-h-dvh flex-col bg-background font-sans text-foreground antialiased">
        <ClientRoot>{children}</ClientRoot>
      </body>
    </html>
  );
}
