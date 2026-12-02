'use client';

import PendingBookOpener from '@/components/PendingBookOpener';
import { useActiveLanguage } from '@/utils/hooks';
import DiscoverContent from './components/DiscoverContent';

export default function DiscoverPage() {
  const language = useActiveLanguage().code;
  return (
    <main className="discover-page mx-auto w-full max-w-4xl px-6 pt-2 sm:pt-6">
      <PendingBookOpener />
      <DiscoverContent key={language} />
    </main>
  );
}
