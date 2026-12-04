'use client';

import { isNativeApp, useIsNativeApp } from '@/lib/native-app';
import { useState, useEffect, useCallback } from 'react';
import { useAppRouter as useRouter } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import VocabList from '@/components/VocabList';
import {
  type VocabEntry,
  type Collection,
  type WordState,
  updateVocabEntry,
  updateVocabState,
  getAllVocab,
  getAllCollections,
  deleteVocabEntry,
  markVocabPushedToAnki,
  saveVocab,
  bulkDeleteVocabEntries,
  peekAllCollections,
  peekAllVocab,
  QUERY_SCOPES,
} from '@/lib/data-layer';
import { useQueryRefresh } from '@/lib/use-query-refresh';
import { useTabScroll } from '@/lib/tab-scroll';
import PageOutline from '@/components/PageOutline';
import {
  addBasicCard,
  addClozeCard,
  syncWordStates,
  reconcileAnkiStates,
  findNewAnkiWords,
  isAnkiConnected,
  getDeckNames,
} from '@/lib/anki';
import { queueForAnki } from '@/lib/anki-queue';
import { useAnkiTransport } from '@/lib/anki-transport';
import VocabStats from './components/VocabStats';
import VocabDetailModal from './components/VocabDetailModal';
import { toast } from 'sonner';
import PageHeader from '@/components/PageHeader';
import VocabTestNavLink from '@/components/NavHeader/components/VocabTestNavLink';
import { useActiveLanguage } from '@/utils/hooks';
import OnboardingTip from '@/components/OnboardingTip';
import { finishPostOnboardingTour, usePostOnboardingTour } from '@/lib/post-onboarding-tour';

function vocabStats(vocab: VocabEntry[]): { total: number; byState: Record<WordState, number> } {
  const byState: Record<WordState, number> = {
    new: 0,
    level1: 0,
    level2: 0,
    level3: 0,
    level4: 0,
    known: 0,
    ignored: 0,
  };
  vocab.forEach((v) => {
    byState[v.state]++;
  });
  return { total: vocab.length, byState };
}

export default function VocabPage() {
  const router = useRouter();
  const t = useTranslations('vocab.page');
  const nativeApp = useIsNativeApp();
  const tStats = useTranslations('vocab.stats');
  const activeLang = useActiveLanguage();
  const ankiTransport = useAnkiTransport();
  const postOnboardingTour = usePostOnboardingTour();
  const showAnkiOnboardingTip = postOnboardingTour?.stage === 'anki';
  const [entries, setEntries] = useState<VocabEntry[]>(() => peekAllVocab() ?? []);
  const [collections, setCollections] = useState<Collection[]>(() => peekAllCollections() ?? []);
  const [stats, setStats] = useState<{
    total: number;
    byState: Record<WordState, number>;
  } | null>(() => {
    const remembered = peekAllVocab();
    return remembered ? vocabStats(remembered) : null;
  });
  const [isLoading, setIsLoading] = useState(() => peekAllVocab() === undefined);
  useTabScroll(!isLoading);
  const [selectedEntry, setSelectedEntry] = useState<VocabEntry | null>(null);
  const [ankiConnected, setAnkiConnected] = useState<boolean | null>(null);
  const [ankiDeck, setAnkiDeck] = useState(activeLang.native);
  const [ankiClozeDeck, setAnkiClozeDeck] = useState(`${activeLang.native}::Cloze`);

  useEffect(() => {
    loadData();
  }, []);
  useQueryRefresh([QUERY_SCOPES.vocab, QUERY_SCOPES.collections], () => void loadData());

  useEffect(() => {
    // Probe AnkiConnect only on the browser-direct transport (#241): on
    // 'addon' (cloud always; selfhost by choice) export goes through the
    // server-side queue, so there is no localhost connection to check — and
    // from a hosted page the probe is blocked by Local Network Access anyway.
    if (isNativeApp() || ankiTransport !== 'ankiconnect') return;
    checkAnkiConnection();
    // Load deck names from settings — match the keys the settings page writes
    const savedDeck = localStorage.getItem('lector-anki-deck');
    if (savedDeck) {
      setAnkiDeck(savedDeck);
    }
    const savedClozeDeck = localStorage.getItem('lector-anki-cloze-deck');
    if (savedClozeDeck) {
      setAnkiClozeDeck(savedClozeDeck);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ankiTransport, nativeApp]);

  const loadData = async () => {
    try {
      const [vocabData, collectionsData] = await Promise.all([getAllVocab(), getAllCollections()]);
      setEntries(vocabData);
      setCollections(collectionsData);
      setStats(vocabStats(vocabData));
    } catch (error) {
      console.error('Failed to load data:', error);
      toast.error(t('loadFailed'), {
        duration: 2000,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const checkAnkiConnection = async () => {
    try {
      const connected = await isAnkiConnected();
      setAnkiConnected(connected);
      if (connected) {
        const decks = await getDeckNames();
        // Only auto-select a deck if the user hasn't saved a preference
        const savedDeck = localStorage.getItem('lector-anki-deck');
        if (!savedDeck) {
          const langNative = activeLang.native.toLowerCase();
          const langName = activeLang.name.toLowerCase();
          const matchedDeck = decks.find((d) => {
            const dl = d.toLowerCase();
            return dl.includes(langNative) || dl.includes(langName);
          });
          if (matchedDeck) {
            setAnkiDeck(matchedDeck);
          } else if (decks.length > 0 && decks[0] !== 'Default') {
            setAnkiDeck(decks[0]);
          }
        }
      }
    } catch {
      setAnkiConnected(false);
    }
  };

  // Handle entry click to view/edit
  const handleEntryClick = (entry: VocabEntry) => {
    setSelectedEntry(entry);
  };

  // Update entry
  const handleUpdateEntry = async (id: string, updates: Partial<VocabEntry>) => {
    try {
      await updateVocabEntry(id, {
        state: updates.state,
        translation: updates.translation,
        sentence: updates.sentence,
      });
      await loadData();
      // Update selected entry if it's the one being edited
      if (selectedEntry?.id === id) {
        setSelectedEntry((prev) => (prev ? { ...prev, ...updates } : null));
      }
      toast.success(t('entryUpdated'), {
        duration: 5000,
      });
    } catch (error) {
      console.error('Failed to update entry:', error);
      toast.error(t('updateFailed'), {
        duration: 5000,
      });
      throw error;
    }
  };

  // Delete entry
  const handleDeleteEntry = async (id: string) => {
    try {
      await deleteVocabEntry(id);
      await loadData();
      toast.success(t('entryDeleted'), {
        duration: 5000,
      });
    } catch (error) {
      console.error('Failed to delete entry:', error);
      toast.error(t('deleteFailed'), {
        duration: 5000,
      });
      throw error;
    }
  };

  const handleBulkDelete = async (vocabIDs: string[]) => {
    const response = await bulkDeleteVocabEntries(vocabIDs);
    await loadData();

    toast[response.success ? 'success' : 'error'](response.message, {
      duration: 5000,
    });
  };

  // Export selected entries to Anki. cardType controls which Anki model
  // (and which deck) is used — Basic front/back cards go to the user's
  // configured Basic deck (ankiDeck); Cloze deletions go to the Cloze deck
  // (ankiClozeDeck). The choice is made via the toggle in VocabList.
  const handleExportToAnki = useCallback(
    async (ids: string[], cardType: 'basic' | 'cloze') => {
      const entriesToExport = entries.filter((e) => ids.includes(e.id) && !e.pushedToAnki);
      if (entriesToExport.length === 0) {
        toast.error(t('allSynced'), {
          duration: 5000,
        });
        return;
      }

      // Addon transport (#241): no browser→AnkiConnect — queue server-side;
      // the Lector addon creates the notes on Anki's next sync and acks them
      // (which is what flips pushedToAnki, so entries stay exportable until
      // then).
      if (ankiTransport === 'addon') {
        try {
          const result = await queueForAnki(entriesToExport.map((e) => ({ id: e.id, cardType })));
          if (result.failed.length > 0) {
            toast.error(
              t('queuedPartial', {
                queued: result.queued,
                failed: result.failed.length,
                error: result.failed[0].error,
              }),
              { duration: 5000 },
            );
          } else {
            toast.success(
              t('queuedOk', { queued: result.queued, cardType: t(`cardType.${cardType}`) }),
              { duration: 5000 },
            );
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : t('queueFailed'), {
            duration: 5000,
          });
        }
        return;
      }

      if (!ankiConnected) {
        toast.error(t('notConnected'), {
          duration: 5000,
        });
        return;
      }

      const targetDeck = cardType === 'cloze' ? ankiClozeDeck : ankiDeck;
      const cardLabel = t(`cardType.${cardType}`);
      // Branched rather than assigned to one variable: the two now take the
      // pack in different positions, because only the cloze card renders a
      // source line. The pack routes unspaced CJK to token spans (#289 4.7).
      const addCard = (deck: string, sentence: string, word: string, translation: string) =>
        cardType === 'cloze'
          ? addClozeCard(deck, sentence, word, translation, translation, undefined, activeLang)
          : addBasicCard(deck, sentence, word, translation, translation, activeLang);

      let successCount = 0;
      let errorCount = 0;

      for (const entry of entriesToExport) {
        try {
          const noteId = await addCard(
            targetDeck,
            entry.sentence,
            entry.text,
            entry.translation, // doubles as the word meaning for now
          );
          await markVocabPushedToAnki(entry.id, noteId);
          successCount++;
        } catch (error) {
          console.error(`Failed to export "${entry.text}":`, error);
          errorCount++;
        }
      }

      await loadData();

      if (errorCount === 0) {
        toast.success(
          t('exported', { count: successCount, cardType: cardLabel, deck: targetDeck }),
          {
            duration: 5000,
          },
        );
      } else {
        toast.error(
          t('exportPartial', { count: successCount, cardType: cardLabel, failed: errorCount }),
          {
            duration: 5000,
          },
        );
      }
    },
    [entries, ankiTransport, ankiConnected, ankiDeck, ankiClozeDeck, activeLang, t],
  );

  // Mark selected entries as known
  const handleMarkAsKnown = useCallback(
    async (ids: string[]) => {
      try {
        for (const id of ids) {
          await updateVocabState(id, 'known');
        }
        await loadData();
        toast.success(t('markedKnown', { count: ids.length }), {
          duration: 5000,
        });
      } catch (error) {
        console.error('Failed to mark as known:', error);
        toast.error(t('markKnownFailed'), {
          duration: 5000,
        });
      }
    },
    [t],
  );

  // Pull Anki card states, upgrade matching vocab entries, and create new
  // entries for Anki words that have never been saved to lector.
  //
  // Anki card → lector state mapping (see ankiCardToState):
  //   New (type 0)              → skipped (queued but not yet studied)
  //   Learning (type 1)         → level1
  //   Relearning (type 3)       → level2
  //   Young (type 2, < 21 d)    → level4
  //   Mature (type 2, ≥ 21 d)   → known
  const handleSyncWithAnki = useCallback(async () => {
    if (!ankiConnected) {
      router.push('/settings#anki-integration');
      return;
    }

    try {
      // Scoped to lector-tagged cards only (see syncWordStates) — the deck
      // configuration is used for exporting, not for back-sync.
      const ankiStates = await syncWordStates();

      // Upgrade existing entries.
      const upgrades = reconcileAnkiStates(entries, ankiStates);
      for (const { id, newState } of upgrades) {
        await updateVocabState(id, newState);
      }

      // Create vocab entries for Anki words not yet in lector.
      const now = new Date();
      const newWords = findNewAnkiWords(entries, ankiStates);
      for (const { text, state, sentence, translation } of newWords) {
        await saveVocab({
          id: crypto.randomUUID(),
          text,
          type: 'word',
          sentence,
          translation,
          state,
          stateUpdatedAt: now,
          reviewCount: 0,
          createdAt: now,
          pushedToAnki: true,
        });
      }

      await loadData();

      // Always surface the upgrade count (even 0) so a no-op sync still reads
      // clearly; only mention imports when some words were actually created.
      const cardCount = ankiStates.size;
      toast.success(
        newWords.length
          ? t('syncedImported', {
              cards: cardCount,
              upgraded: upgrades.length,
              imported: newWords.length,
            })
          : t('synced', { cards: cardCount, upgraded: upgrades.length }),
        { duration: 5000 },
      );
    } catch (error) {
      console.error('Failed to sync with Anki:', error);
      toast.error(t('syncFailed'), { duration: 5000 });
    }
  }, [entries, ankiConnected, router, t]);

  const openAnkiSetup = useCallback(() => {
    finishPostOnboardingTour();
    router.push('/settings#anki-integration');
  }, [router]);

  return (
    <main className="native-compact-page mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader title={t('title')}>
        <div className="flex flex-wrap items-center gap-2">
          <VocabTestNavLink />
          {ankiTransport === 'addon' ? (
            <div className="relative">
              <button
                type="button"
                onClick={openAnkiSetup}
                className={`inline-flex min-h-11 min-w-11 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--primary)_14%,var(--card))] px-3 py-1 text-sm font-medium text-primary transition-shadow sm:min-h-0 sm:min-w-0 ${
                  showAnkiOnboardingTip
                    ? 'relative z-[60] ring-2 ring-[var(--gold-strong)] ring-offset-2 ring-offset-background'
                    : 'hover:ring-2 hover:ring-primary/30'
                }`}
                data-testid="anki-addon-pill"
                title={t('openAnkiSetup')}
              >
                <span className="h-2 w-2 rounded-full bg-primary" />
                {t('addonPill')}
              </button>
              {showAnkiOnboardingTip && (
                <OnboardingTip
                  title={t('ankiTip.title')}
                  body={t('ankiTip.body')}
                  onDismiss={finishPostOnboardingTour}
                  testId="post-onboarding-anki-tip"
                  className="absolute top-[calc(100%+0.75rem)] right-0"
                />
              )}
            </div>
          ) : nativeApp ? null : ankiConnected === null ? (
            <span className="text-sm text-muted-foreground">{t('checking')}</span>
          ) : ankiConnected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--primary)_14%,var(--card))] px-3 py-1 text-sm font-medium text-primary">
              <span className="h-2 w-2 rounded-full bg-primary" />
              {t('connected')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--destructive)_12%,var(--card))] px-3 py-1 text-sm font-medium text-destructive">
              <span className="h-2 w-2 rounded-full bg-destructive" />
              {t('disconnected')}
            </span>
          )}
        </div>
      </PageHeader>
      {stats &&
        (nativeApp ? (
          <details className="mb-3">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-sm text-muted-foreground">
              {tStats('total')} · {stats.total}
            </summary>
            <VocabStats stats={stats} />
          </details>
        ) : (
          <div className="mb-6">
            <VocabStats stats={stats} />
          </div>
        ))}
      {isLoading ? (
        <PageOutline variant="list" />
      ) : (
        <VocabList
          entries={entries}
          collections={collections}
          onEntryClick={handleEntryClick}
          onExportToAnki={handleExportToAnki}
          onMarkAsKnown={handleMarkAsKnown}
          onBulkDelete={handleBulkDelete}
          // Pull-sync is the browser→AnkiConnect path; on the addon transport
          // review state pushes itself, so the button would be a dead end.
          onSyncWithAnki={nativeApp || ankiTransport === 'addon' ? undefined : handleSyncWithAnki}
          showAnkiOnboardingTip={showAnkiOnboardingTip && ankiTransport !== 'addon'}
          onAnkiOnboardingTipDone={finishPostOnboardingTour}
        />
      )}
      {selectedEntry && (
        <VocabDetailModal
          entry={selectedEntry}
          onClose={() => setSelectedEntry(null)}
          onUpdate={handleUpdateEntry}
          onDelete={handleDeleteEntry}
        />
      )}
    </main>
  );
}
