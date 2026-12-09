'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Ban,
  Download,
  Flag,
  Highlighter,
  MessageSquare,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  exportAnnotationsMarkdown,
  type AnnotationColor,
  type PublicAnnotation,
  type ReaderAnnotation,
} from '@/lib/annotations';

export type AnnotationsDrawerTab = 'mine' | 'community';

export interface AnnotationDraftSelection {
  blockIndex: number;
  startWord: number;
  endWord: number;
  quoteText: string;
}

export interface ReaderAnnotationsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: AnnotationsDrawerTab;
  onTabChange: (tab: AnnotationsDrawerTab) => void;
  bookTitle: string;
  annotations: ReaderAnnotation[];
  publicAnnotations: PublicAnnotation[];
  canSharePublic: boolean;
  isLoadingPublic?: boolean;
  filterBlockIndex: number | null;
  onClearFilterBlock: () => void;
  draftSelection: AnnotationDraftSelection | null;
  onClearDraft: () => void;
  onJumpToBlock: (blockIndex: number) => void;
  onCreateAnnotation: (payload: {
    blockIndex: number;
    startWord: number;
    endWord: number;
    quoteText: string;
    note: string;
    color: AnnotationColor;
    isPublic: boolean;
  }) => Promise<void>;
  onUpdateAnnotation: (
    id: string,
    payload: { note: string; color: AnnotationColor; isPublic: boolean },
  ) => Promise<void>;
  onDeleteAnnotation: (id: string) => Promise<void>;
  onReportAnnotation: (id: string, reason: string) => Promise<void>;
  onBlockUser: (userId: string) => Promise<void>;
}

const COLOR_OPTIONS: ReadonlyArray<{
  value: AnnotationColor;
  dotClass: string;
  labelKey: 'colorAmber' | 'colorSage' | 'colorSky';
}> = [
  { value: 'amber', dotClass: 'bg-amber-400 dark:bg-amber-400', labelKey: 'colorAmber' },
  { value: 'sage', dotClass: 'bg-emerald-400 dark:bg-emerald-400', labelKey: 'colorSage' },
  { value: 'sky', dotClass: 'bg-sky-400 dark:bg-sky-400', labelKey: 'colorSky' },
];

const DOT_CLASS_BY_COLOR: Record<AnnotationColor, string> = {
  amber: 'bg-amber-400',
  sage: 'bg-emerald-400',
  sky: 'bg-sky-400',
};

function publicAuthorName(item: PublicAnnotation): string {
  const custom = (item as PublicAnnotation & { customDisplayName?: string | null }).customDisplayName;
  return custom?.trim() || item.author;
}

function downloadMarkdown(filename: string, content: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function sanitizeFilename(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return `${cleaned || 'notes'}-notes.md`;
}

/**
 * Slide-over / modal drawer for personal highlights, notes, Markdown export,
 * and optional anonymous book discussions.
 */
export default function ReaderAnnotationsDrawer({
  open,
  onOpenChange,
  tab,
  onTabChange,
  bookTitle,
  annotations,
  publicAnnotations,
  canSharePublic,
  isLoadingPublic = false,
  filterBlockIndex,
  onClearFilterBlock,
  draftSelection,
  onClearDraft,
  onJumpToBlock,
  onCreateAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onReportAnnotation,
  onBlockUser,
}: ReaderAnnotationsDrawerProps) {
  const t = useTranslations('reader.annotations');
  const jumpingRef = useRef(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorColor, setEditorColor] = useState<AnnotationColor>('amber');
  const [editorNote, setEditorNote] = useState('');
  const [editorPublic, setEditorPublic] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [isReporting, setIsReporting] = useState(false);

  // Sync inline editor when a fresh selection draft arrives.
  useEffect(() => {
    if (!draftSelection) return;
    setEditingId(null);
    setEditorColor('amber');
    setEditorNote('');
    setEditorPublic(false);
    setEditorError(null);
  }, [draftSelection]);

  // Reset transient editor/report forms when the drawer closes.
  useEffect(() => {
    if (open) return;
    setEditingId(null);
    setReportingId(null);
    setReportReason('');
    setEditorError(null);
  }, [open]);

  const activeTab: AnnotationsDrawerTab = canSharePublic ? tab : 'mine';
  const editingAnnotation = editingId
    ? (annotations.find((item) => item.id === editingId) ?? null)
    : null;
  const editorQuote = draftSelection?.quoteText ?? editingAnnotation?.quoteText ?? '';
  const isEditorOpen = Boolean(draftSelection || editingAnnotation);

  const startEditing = (item: ReaderAnnotation) => {
    onClearDraft();
    setEditingId(item.id);
    setEditorColor(item.color);
    setEditorNote(item.note);
    setEditorPublic(item.isPublic === 1);
    setEditorError(null);
  };

  const cancelEditor = () => {
    onClearDraft();
    setEditingId(null);
    setEditorNote('');
    setEditorPublic(false);
    setEditorError(null);
  };

  const handleSaveEditor = async () => {
    if (isSaving) return;
    setIsSaving(true);
    setEditorError(null);
    try {
      const sharePublic = canSharePublic ? editorPublic : false;
      if (draftSelection) {
        await onCreateAnnotation({
          blockIndex: draftSelection.blockIndex,
          startWord: draftSelection.startWord,
          endWord: draftSelection.endWord,
          quoteText: draftSelection.quoteText,
          note: editorNote.trim(),
          color: editorColor,
          isPublic: sharePublic,
        });
        onClearDraft();
      } else if (editingAnnotation) {
        await onUpdateAnnotation(editingAnnotation.id, {
          note: editorNote.trim(),
          color: editorColor,
          isPublic: sharePublic,
        });
        setEditingId(null);
      }
      setEditorNote('');
      setEditorPublic(false);
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await onDeleteAnnotation(id);
      if (editingId === id) setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleReportSubmit = async (id: string) => {
    const trimmed = reportReason.trim();
    if (!trimmed || isReporting) return;
    setIsReporting(true);
    try {
      await onReportAnnotation(id, trimmed);
      setReportingId(null);
      setReportReason('');
    } finally {
      setIsReporting(false);
    }
  };

  const handleBlock = async (userId: string) => {
    if (busyId) return;
    setBusyId(userId);
    try {
      await onBlockUser(userId);
    } finally {
      setBusyId(null);
    }
  };

  const handleJump = (blockIndex: number) => {
    jumpingRef.current = true;
    onOpenChange(false);
    requestAnimationFrame(() => {
      onJumpToBlock(blockIndex);
      jumpingRef.current = false;
    });
  };

  const visiblePublicAnnotations =
    filterBlockIndex !== null
      ? publicAnnotations.filter((item) => item.blockIndex === filterBlockIndex)
      : publicAnnotations;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        finalFocus={() => !jumpingRef.current}
        viewportClassName="items-end justify-end p-0 sm:items-stretch"
        className="flex h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl rounded-b-none sm:h-full sm:max-w-md sm:rounded-none sm:border-y-0 sm:border-r-0"
        data-testid="annotations-drawer"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Highlighter className="size-4 text-muted-foreground" aria-hidden />
            <DialogTitle className="text-base">{t('title')}</DialogTitle>
          </div>
          <DialogClose
            aria-label={t('close')}
            className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </DialogClose>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2">
          <div className="flex items-center gap-1" role="tablist" aria-label={t('title')}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'mine'}
              data-testid="annotations-tab-mine"
              onClick={() => onTabChange('mine')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'mine'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              }`}
            >
              {t('myNotes')}
              {annotations.length > 0 && ` (${annotations.length})`}
            </button>
            {canSharePublic && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'community'}
                data-testid="annotations-tab-community"
                onClick={() => onTabChange('community')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'community'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                <MessageSquare className="size-3.5" aria-hidden />
                {t('community')}
                {publicAnnotations.length > 0 && ` (${publicAnnotations.length})`}
              </button>
            )}
          </div>
          {activeTab === 'mine' && annotations.length > 0 && (
            <button
              type="button"
              data-testid="export-annotations-md"
              onClick={() =>
                downloadMarkdown(
                  sanitizeFilename(bookTitle),
                  exportAnnotationsMarkdown(bookTitle, annotations),
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Download className="size-3.5" aria-hidden />
              <span>{t('exportMarkdown')}</span>
            </button>
          )}
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {activeTab === 'mine' && (
            <>
              {isEditorOpen && (
                <div
                  data-testid="annotation-editor"
                  className="space-y-3 rounded-xl border border-border bg-muted/40 p-3"
                >
                  <blockquote className="border-l-2 border-primary/50 pl-2.5 text-sm leading-relaxed text-foreground italic">
                    {editorQuote}
                  </blockquote>

                  <div className="flex items-center gap-2" role="radiogroup">
                    {COLOR_OPTIONS.map((opt) => {
                      const selected = editorColor === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={t(opt.labelKey)}
                          data-testid={`annotation-color-${opt.value}`}
                          onClick={() => setEditorColor(opt.value)}
                          className={`grid size-7 place-items-center rounded-full border transition-all ${
                            selected
                              ? 'border-foreground ring-2 ring-foreground/25'
                              : 'border-transparent hover:border-border'
                          }`}
                        >
                          <span className={`size-4 rounded-full ${opt.dotClass}`} />
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    value={editorNote}
                    onChange={(e) => setEditorNote(e.target.value)}
                    placeholder={t('notePlaceholder')}
                    maxLength={2000}
                    rows={3}
                    data-testid="annotation-note-input"
                    className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring focus:outline-none"
                  />

                  {canSharePublic && (
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
                      <input
                        type="checkbox"
                        checked={editorPublic}
                        onChange={(e) => setEditorPublic(e.target.checked)}
                        data-testid="annotation-share-public"
                        className="size-4 rounded border-input accent-primary"
                      />
                      <span>{t('sharePublic')}</span>
                    </label>
                  )}

                  {editorError && (
                    <p className="text-xs text-destructive" role="alert">
                      {editorError}
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={cancelEditor}
                      disabled={isSaving}
                      data-testid="annotation-cancel-btn"
                    >
                      {t('cancel')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleSaveEditor()}
                      disabled={isSaving}
                      data-testid="annotation-save-btn"
                    >
                      {isSaving ? t('saving') : t('save')}
                    </Button>
                  </div>
                </div>
              )}

              {annotations.length === 0 && !isEditorOpen ? (
                <p
                  data-testid="annotations-empty-mine"
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  {t('emptyMine')}
                </p>
              ) : (
                <ul className="space-y-2.5" data-testid="annotations-mine-list">
                  {annotations.map((item) => (
                    <li
                      key={item.id}
                      data-testid={`my-annotation-${item.id}`}
                      className="space-y-2 rounded-xl border border-border/80 bg-card p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleJump(item.blockIndex)}
                          title={t('jumpToPassage')}
                          data-testid={`jump-annotation-${item.id}`}
                          className="group flex min-w-0 flex-1 items-start gap-2 text-left"
                        >
                          <span
                            className={`mt-1.5 size-2.5 shrink-0 rounded-full ${DOT_CLASS_BY_COLOR[item.color]}`}
                            aria-hidden
                          />
                          <span className="line-clamp-3 text-sm font-medium text-foreground group-hover:underline">
                            “{item.quoteText}”
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEditing(item)}
                            aria-label={t('edit')}
                            title={t('edit')}
                            data-testid={`edit-annotation-${item.id}`}
                            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            <Pencil className="size-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(item.id)}
                            disabled={busyId === item.id}
                            aria-label={t('delete')}
                            title={t('delete')}
                            data-testid={`delete-annotation-${item.id}`}
                            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      </div>

                      {item.note && (
                        <p className="pl-4.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground/90">
                          {item.note}
                        </p>
                      )}

                      <div className="flex items-center gap-2 pl-4.5 text-[11px] text-muted-foreground">
                        <span>{item.createdAt.slice(0, 10)}</span>
                        {item.isPublic === 1 && canSharePublic && (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground/80">
                            {t('shared')}
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {activeTab === 'community' && canSharePublic && (
            <>
              {filterBlockIndex !== null && (
                <div className="flex items-center justify-between rounded-lg bg-muted/60 px-3 py-1.5 text-xs">
                  <span className="text-muted-foreground">{t('paragraphFilter')}</span>
                  <button
                    type="button"
                    onClick={onClearFilterBlock}
                    data-testid="clear-paragraph-filter"
                    className="font-medium text-primary hover:underline"
                  >
                    {t('showAllParagraphs')}
                  </button>
                </div>
              )}

              {isLoadingPublic ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {t('loadingCommunity')}
                </p>
              ) : visiblePublicAnnotations.length === 0 ? (
                <p
                  data-testid="annotations-empty-community"
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  {filterBlockIndex !== null ? t('emptyCommunityParagraph') : t('emptyCommunity')}
                </p>
              ) : (
                <ul className="space-y-2.5" data-testid="annotations-community-list">
                  {visiblePublicAnnotations.map((item) => (
                    <li
                      key={item.id}
                      data-testid={`public-annotation-${item.id}`}
                      className="space-y-2 rounded-xl border border-border/80 bg-card p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <div className="flex items-center gap-2">
                          <span
                            className={`size-2 shrink-0 rounded-full ${DOT_CLASS_BY_COLOR[item.color]}`}
                            aria-hidden
                          />
                          <span className="font-medium text-foreground">
                            {publicAuthorName(item)}
                          </span>
                        </div>
                        <span>{item.createdAt.slice(0, 10)}</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleJump(item.blockIndex)}
                        title={t('jumpToPassage')}
                        className="block text-left text-sm text-foreground/90 italic hover:underline"
                      >
                        “{item.quoteText}”
                      </button>

                      {item.note && (
                        <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                          {item.note}
                        </p>
                      )}

                      {!item.isMine && (
                        <div className="space-y-2 pt-1">
                          <div className="flex items-center gap-3 text-xs text-muted-foreground">
                            <button
                              type="button"
                              onClick={() => {
                                setReportingId(reportingId === item.id ? null : item.id);
                                setReportReason('');
                              }}
                              data-testid={`report-annotation-${item.id}`}
                              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <Flag className="size-3" aria-hidden />
                              <span>{t('report')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleBlock(item.userId)}
                              disabled={busyId === item.userId}
                              data-testid={`block-user-${item.userId}`}
                              className="inline-flex items-center gap-1 transition-colors hover:text-destructive disabled:opacity-50"
                            >
                              <Ban className="size-3" aria-hidden />
                              <span>{t('blockUser')}</span>
                            </button>
                          </div>

                          {reportingId === item.id && (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={reportReason}
                                onChange={(e) => setReportReason(e.target.value)}
                                placeholder={t('reportPlaceholder')}
                                maxLength={500}
                                data-testid={`report-reason-${item.id}`}
                                className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-1 text-xs text-foreground focus:border-ring focus:outline-none"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={!reportReason.trim() || isReporting}
                                onClick={() => void handleReportSubmit(item.id)}
                                data-testid={`report-submit-${item.id}`}
                              >
                                {t('reportSubmit')}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
