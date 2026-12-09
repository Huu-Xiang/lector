'use client';

import { lessonHeading } from '@/lib/lesson-heading';
import { useCollectionDisplay } from '@/lib/library-titles';
import { useEffect, useMemo, useState, use } from 'react';
import { useAppRouter as useRouter } from '@/lib/app-navigation';
import { useTranslations } from 'next-intl';
import { AppLink as Link } from '@/lib/app-navigation';
import { ArrowLeft, ChevronRight, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import LessonFormModal from '@/components/LessonFormModal';
import PageOutline from '@/components/PageOutline';
import { useQueryRefresh } from '@/lib/use-query-refresh';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable';
import {
  getCollection,
  getLessonsForCollection,
  getLesson,
  addLessonToCollection,
  updateLesson,
  deleteCollection,
  deleteLesson,
  reorderLessons,
  updateCollection,
  getAllGroups,
  createGroup,
  retryTranscription,
  peekAllCollections,
  peekAllGroups,
  peekCollection,
  peekLessonsForCollection,
  QUERY_SCOPES,
  type Collection,
  type CollectionGroup,
  type LessonSummary,
} from '@/lib/data-layer';
import BookDownloadControl from '../components/BookDownloadControl';
import AudiobookPanel from '../components/AudiobookPanel';
import { prefetchLesson } from '@/lib/reading-prefetch';
import SortableLessonRow from '../components/SortableLessonRow';
import CollectionFormModal, { type CollectionFormData } from '../components/CollectionFormModal';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { Select } from '@/components/ui/select';
import { useIsNativeApp } from '@/lib/native-app';
import CollectionArtwork from '@/components/CollectionCard/CollectionArtwork';
import { useIsNativePhone } from '@/lib/use-native-phone';
import { confirmNativeAction } from '@/lib/native-confirm';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export default function CollectionPage({ params }: { params: Promise<{ id: string }> }) {
  const t = useTranslations('library');
  const nativeApp = useIsNativeApp();
  const nativePhone = useIsNativePhone();
  const { id } = use(params);
  const router = useRouter();
  const [collection, setCollection] = useState<Collection | null>(
    () => peekCollection(id) ?? peekAllCollections()?.find((c) => c.id === id) ?? null,
  );
  const shownTitle = useCollectionDisplay({
    id: collection?.id ?? '',
    title: collection?.title ?? '',
    language: collection?.language,
  }).title;
  const [lessons, setLessons] = useState<LessonSummary[]>(() => peekLessonsForCollection(id) ?? []);
  const [groups, setGroups] = useState<CollectionGroup[]>(() => peekAllGroups() ?? []);
  const [isLoading, setIsLoading] = useState(
    () => peekCollection(id) === undefined || peekLessonsForCollection(id) === undefined,
  );
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingLessonId, setEditingLessonId] = useState<string | null>(null);
  const [editingInitial, setEditingInitial] = useState<{
    title: string;
    textContent: string;
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Keep the identity stable: the modal resets its fields whenever `initial`
  // changes, so a fresh object every render would discard what the user types.
  const editInitial = useMemo(
    () => (collection ? { title: collection.title, author: collection.author } : null),
    [collection],
  );

  const [reloads, setReloads] = useState(0);
  useQueryRefresh([QUERY_SCOPES.collections, QUERY_SCOPES.lessons, QUERY_SCOPES.groups], () =>
    setReloads((n) => n + 1),
  );

  useEffect(() => {
    async function load() {
      try {
        const [col, les, grps] = await Promise.all([
          getCollection(id),
          getLessonsForCollection(id),
          getAllGroups(),
        ]);
        if (!col) {
          router.push('/');
          return;
        }
        setCollection(col);
        setLessons(les);
        setGroups(grps);
      } catch (err) {
        console.error('Error loading collection:', err);
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, [id, router, reloads]);

  async function handleDelete() {
    if (
      !(await confirmNativeAction({
        message: t('collection.deleteConfirm'),
        confirmLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
        destructive: true,
      }))
    )
      return;
    try {
      await deleteCollection(id);
      router.push('/');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.deleteCollection'));
    }
  }

  async function handleEditCollection(data: CollectionFormData) {
    try {
      await updateCollection(id, data);
      const updated = await getCollection(id);
      if (updated) setCollection(updated);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.updateCollection'));
      throw error;
    }
  }

  async function handleDeleteLesson(lessonId: string, title: string) {
    if (
      !(await confirmNativeAction({
        message: t('collection.deleteLessonConfirm', { title }),
        confirmLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
        destructive: true,
      }))
    )
      return;
    try {
      await deleteLesson(lessonId);
      setLessons((prev) => prev.filter((l) => l.id !== lessonId));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.deleteLesson'));
    }
  }

  async function refreshLessons() {
    const updated = await getLessonsForCollection(id);
    setLessons(updated);
  }

  // While an audio lesson is transcribing in the background (#185), poll the
  // list so the row flips to readable (or to a retryable error) on its own.
  const hasTranscribing = lessons.some(
    (l) => l.transcriptionStatus === 'pending' || l.transcriptionStatus === 'processing',
  );
  useEffect(() => {
    if (!hasTranscribing) return;
    const timer = setInterval(async () => {
      try {
        setLessons(await getLessonsForCollection(id, { fresh: true }));
      } catch {
        /* transient — next tick retries */
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [hasTranscribing, id]);

  async function handleRetryTranscription(lessonId: string) {
    try {
      await retryTranscription(lessonId);
      await refreshLessons();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.retryTranscription'));
    }
  }

  async function handleAddLesson(data: { title: string; textContent: string }) {
    await addLessonToCollection(id, data);
    await refreshLessons();
  }

  async function openEditLesson(lessonId: string) {
    const lesson = await getLesson(lessonId, { fresh: true });
    if (!lesson) return;
    setEditingInitial({ title: lesson.title, textContent: lesson.textContent ?? '' });
    setEditingLessonId(lessonId);
  }

  async function handleEditLesson(data: { title: string; textContent: string }) {
    if (!editingLessonId) return;
    try {
      await updateLesson(editingLessonId, data);
      await refreshLessons();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.updateLesson'));
      throw error;
    }
  }

  function handleLessonDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    moveLesson(
      lessons.findIndex((l) => l.id === active.id),
      lessons.findIndex((l) => l.id === over.id),
    );
  }

  function moveLesson(oldIndex: number, newIndex: number) {
    const previous = lessons;
    if (oldIndex < 0 || newIndex < 0 || newIndex >= previous.length) return;
    const next = arrayMove(previous, oldIndex, newIndex);
    setLessons(next);
    void reorderLessons(
      id,
      next.map((l) => l.id),
    ).catch((error) => {
      setLessons(previous);
      toast.error(error instanceof Error ? error.message : t('errors.reorderLessons'));
    });
  }

  async function handleGroupChange(value: string) {
    try {
      if (value === '__new__') {
        const name = prompt(t('collection.newGroupPrompt'));
        if (!name?.trim()) return;
        const newId = await createGroup(name.trim());
        await updateCollection(id, { groupId: newId });
        const [updatedCol, updatedGroups] = await Promise.all([getCollection(id), getAllGroups()]);
        if (updatedCol) setCollection(updatedCol);
        setGroups(updatedGroups);
      } else {
        const groupId = value === '' ? null : value;
        await updateCollection(id, { groupId });
        const updatedCol = await getCollection(id);
        if (updatedCol) setCollection(updatedCol);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('errors.updateCollection'));
    }
  }

  function getContinueLesson(): LessonSummary | undefined {
    // Find first incomplete lesson
    return lessons.find((l) => l.progress_percentComplete < 95);
  }

  if (isLoading) {
    return (
      <main className="native-compact-page mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
        {collection && (
          <h1 className="native-page-title mb-8 text-3xl font-bold text-foreground">
            {shownTitle}
          </h1>
        )}
        <PageOutline variant="list" />
      </main>
    );
  }

  if (!collection) return null;

  const continueLesson = getContinueLesson();
  const bookTitles = [collection.title, shownTitle].filter(Boolean);
  const completedCount = lessons.filter((l) => l.progress_percentComplete >= 95).length;
  const progressPercent = Math.round(Math.min(100, Math.max(0, collection.avgProgress)));

  return (
    <main className="native-compact-page mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
      {/* Back link */}
      <Link
        href="/"
        className={`mb-6 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground ${nativeApp ? 'max-sm:hidden' : ''}`}
      >
        <ArrowLeft className="h-4 w-4" />
        {t('collection.back')}
      </Link>

      {/* Collection header */}
      <div className={nativeApp ? 'native-collection-hero mb-4 sm:mb-8' : 'mb-8'}>
        {nativeApp && (
          <div className="native-collection-cover hidden" data-testid="native-collection-cover">
            <CollectionArtwork collection={collection} title={shownTitle} original={null} />
          </div>
        )}
        <div className="flex items-center gap-2">
          <h1 className="native-page-title min-w-0 text-3xl font-bold break-words text-foreground">
            {shownTitle}
          </h1>
          {nativeApp ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon-lg" />}
                aria-label={t('collection.actions')}
              >
                <Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-max min-w-36">
                <DropdownMenuItem className="min-h-11" onClick={() => setIsEditOpen(true)}>
                  <Pencil aria-hidden />
                  {t('collection.editDetails')}
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-11" variant="destructive" onClick={handleDelete}>
                  <Trash2 aria-hidden />
                  {t('common.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setIsEditOpen(true)}
              aria-label={t('collection.editDetails')}
              data-testid="edit-collection"
            >
              <Pencil className="h-4 w-4" />
            </Button>
          )}
        </div>
        <p className="native-subtitle mt-1 text-sm text-muted-foreground">
          {collection.author} &middot; {t('collection.lessonsCount', { count: lessons.length })}
          {completedCount > 0 && ` \u00b7 ${t('collection.completed', { count: completedCount })}`}
        </p>
        {nativeApp && progressPercent > 0 && (
          <span
            className="native-collection-progress hidden tabular-nums"
            data-testid="native-collection-progress"
          >
            {progressPercent}%
          </span>
        )}

        {nativeApp ? (
          <details className="native-collection-group mt-1">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-3" aria-hidden />
              {t('collection.group')}{' '}
              {groups.find((group) => group.id === collection.groupId)?.name ??
                t('collection.none')}
            </summary>
            <div className="mb-2 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void handleGroupChange('')}>
                {t('collection.none')}
              </Button>
              {groups.map((group) => (
                <Button
                  key={group.id}
                  variant="outline"
                  onClick={() => void handleGroupChange(group.id)}
                  aria-pressed={collection.groupId === group.id}
                >
                  {group.name}
                </Button>
              ))}
              <Button variant="outline" onClick={() => void handleGroupChange('__new__')}>
                {t('collection.newGroupOption')}
              </Button>
            </div>
          </details>
        ) : (
          <div className="mt-3 flex items-center gap-2">
            <label htmlFor="group-select" className="text-sm text-muted-foreground">
              {t('collection.group')}
            </label>
            <Select
              wrapperClassName="inline-block"
              id="group-select"
              value={collection.groupId || ''}
              onChange={(e) => handleGroupChange(e.target.value)}
              data-testid="group-select"
            >
              <option value="">{t('collection.none')}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              <option value="__new__">{t('collection.newGroupOption')}</option>
            </Select>
          </div>
        )}

        <BookDownloadControl key={collection.id} collection={collection} />

        <div
          className={
            nativeApp
              ? 'native-collection-continue mt-1 flex items-center gap-3'
              : 'mt-4 flex items-center gap-3'
          }
        >
          {continueLesson && (
            <Link
              href={`/read/${continueLesson.id}`}
              onPointerDown={() => {
                router.prefetch(`/read/${continueLesson.id}`);
                void prefetchLesson(continueLesson.id);
              }}
              onTouchStart={() => {
                router.prefetch(`/read/${continueLesson.id}`);
                void prefetchLesson(continueLesson.id);
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              {t('collection.continueReading')}
            </Link>
          )}
          {!nativeApp && (
            <button
              onClick={handleDelete}
              data-testid="collection-delete"
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-2.5 text-sm text-destructive hover:bg-accent"
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {t('common.delete')}
            </button>
          )}
        </div>
      </div>

      {!/^library-[a-z]{2,3}-/.test(collection.id) && (
        <AudiobookPanel
          key={collection.id}
          collectionId={collection.id}
          lessons={lessons}
          onReadyChange={async () => setLessons(await getLessonsForCollection(id, { fresh: true }))}
        />
      )}

      {/* Lesson list */}
      <div
        className={
          nativeApp
            ? 'native-collection-chapters divide-y divide-border rounded-xl border border-border bg-card'
            : 'space-y-2'
        }
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleLessonDragEnd}
        >
          <SortableContext items={lessons.map((l) => l.id)} strategy={verticalListSortingStrategy}>
            {lessons.map((lesson, i) => (
              <SortableLessonRow
                key={lesson.id}
                lesson={lesson}
                index={i}
                heading={lessonHeading(lesson, bookTitles, lessons.length)}
                lessonCount={lessons.length}
                compact={nativeApp}
                onMove={moveLesson}
                onEdit={openEditLesson}
                onDelete={handleDeleteLesson}
                onRetryTranscription={handleRetryTranscription}
              />
            ))}
          </SortableContext>
        </DndContext>

        {!nativePhone && (
          <button
            onClick={() => setIsAddOpen(true)}
            data-testid="add-lesson"
            className="group flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-transparent px-5 py-4 text-sm font-medium text-muted-foreground transition-all hover:bg-accent hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
            {t('collection.addLesson')}
          </button>
        )}
      </div>

      {nativePhone && (
        <button
          onClick={() => setIsAddOpen(true)}
          data-testid="add-lesson"
          className="native-collection-add mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-transparent px-5 py-4 text-sm font-medium text-muted-foreground transition-all hover:bg-accent hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
          {t('collection.addLesson')}
        </button>
      )}

      <CollectionFormModal
        isOpen={isEditOpen}
        initial={editInitial}
        onClose={() => setIsEditOpen(false)}
        onSave={handleEditCollection}
      />
      <LessonFormModal
        isOpen={isAddOpen}
        mode="create"
        onClose={() => setIsAddOpen(false)}
        onSave={handleAddLesson}
      />
      <LessonFormModal
        isOpen={editingLessonId !== null}
        mode="edit"
        initial={editingInitial}
        onClose={() => {
          setEditingLessonId(null);
          setEditingInitial(null);
        }}
        onSave={handleEditLesson}
      />
    </main>
  );
}
