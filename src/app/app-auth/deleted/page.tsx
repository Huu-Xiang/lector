'use client';
import { Suspense, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
function Deleted() {
  const params = useSearchParams();
  const state = params.get('state');
  useEffect(() => {
    if (/^[a-f0-9]{64}$/.test(state ?? ''))
      window.location.replace(
        `readfox://auth-complete?deleted=1&transport=device-v1&state=${state}`,
      );
  }, [state]);
  return null;
}
export default function DeletedPage() {
  return (
    <Suspense>
      <Deleted />
    </Suspense>
  );
}
