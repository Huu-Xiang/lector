'use client';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { validLocalId, resolvedLocalParams } from '@/lib/app-routes';
import { useTranslations } from 'next-intl';
const Collection = dynamic(() => import('@/app/(app)/collection/[id]/page'));
const Reader = dynamic(() => import('@/app/(app)/read/[bookId]/page'));
export default function ParamPage({ kind }: { kind: 'collection' | 'read' }) {
  const search = useSearchParams();
  const t = useTranslations('chrome.error');
  const key = kind === 'read' ? 'bookId' : 'id';
  const id = search.getAll(key).length === 1 ? search.get(key) : null;
  if (!validLocalId(id)) return <p role="alert">{t('body')}</p>;
  const params = resolvedLocalParams(id);
  return kind === 'read' ? (
    <Reader key={id} params={params} />
  ) : (
    <Collection key={id} params={params} />
  );
}
