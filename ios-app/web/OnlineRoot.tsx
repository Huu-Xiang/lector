'use client';
import type { ReactNode } from 'react';
import AuthGuard from '@/components/AuthGuard';
import BillingGuard from '@/components/BillingGuard';
import SetupGuard from '@/components/SetupGuard';
import ChatWidget from '@/components/ChatWidget';
import SessionOnly from '@/components/SessionOnly';
import NativePageTransition from '@/components/NativeBridge/NativePageTransition';
import NavHeader from '@/components/NavHeader';
import NativeBridge from '@/components/NativeBridge';
import ServiceWorkerRegistrar from '@/components/ServiceWorkerRegistrar';
import TimezoneSync from '@/components/TimezoneSync';
import AiDataNotice from '@/components/AiDataNotice';
import PlanLimitPrompt from '@/components/PlanLimitPrompt';
import { Toaster } from 'sonner';
export default function OnlineRoot({ children }: { children: ReactNode }) {
  return (
    <>
      <AuthGuard>
        <BillingGuard>
          <TimezoneSync />
          <SetupGuard>
            <div className="app-shell flex min-h-0 flex-1 flex-col">
              <SessionOnly>
                <NavHeader />
              </SessionOnly>
              <div id="main-content" className="flex min-h-0 flex-1 flex-col">
                <NativePageTransition>{children}</NativePageTransition>
              </div>
              <SessionOnly>
                <ChatWidget />
              </SessionOnly>
              <AiDataNotice />
              <PlanLimitPrompt />
            </div>
          </SetupGuard>
        </BillingGuard>
      </AuthGuard>
      <NativeBridge />
      <ServiceWorkerRegistrar />
      <Toaster />
    </>
  );
}
