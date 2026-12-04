import {
  Clipboard,
  Compass,
  Pencil,
  List,
  Library,
  ChartBar,
  Settings,
  UserRound,
} from 'lucide-react';

export const navLinks = [
  { href: '/', labelKey: 'library' },
  { href: '/discover', labelKey: 'discover' },
  { href: '/practice', labelKey: 'practice' },
  { href: '/journal', labelKey: 'journal' },
  { href: '/vocab', labelKey: 'vocab' },
  { href: '/stats', labelKey: 'stats' },
  { href: '/settings', labelKey: 'settings' },
] as const;

export const learningNavLinks = navLinks.filter((link) => link.href !== '/settings');

export const iconMap: Record<string, React.FC<{ size?: number | string }>> = {
  '/': Library,
  '/discover': Compass,
  '/practice': Clipboard,
  '/journal': Pencil,
  '/vocab': List,
  '/stats': ChartBar,
  '/settings': Settings,
  '/me': UserRound,
};
