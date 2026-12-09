import { apiFetch } from './api-base';

export type AnnotationColor = 'amber' | 'sage' | 'sky';
export interface ReaderAnnotation {
  id: string;
  userId: string;
  collectionId: string;
  lessonId: string;
  publicBookKey: string | null;
  blockIndex: number;
  startWord: number;
  endWord: number;
  quoteText: string;
  note: string;
  color: AnnotationColor;
  isPublic: number;
  hidden: number;
  createdAt: string;
  updatedAt: string;
}
export type PublicAnnotation = Pick<
  ReaderAnnotation,
  | 'id'
  | 'userId'
  | 'blockIndex'
  | 'startWord'
  | 'endWord'
  | 'quoteText'
  | 'note'
  | 'color'
  | 'createdAt'
  | 'updatedAt'
> & { author: string; isMine: boolean };
export type CreateAnnotation = Pick<
  ReaderAnnotation,
  'collectionId' | 'lessonId' | 'blockIndex' | 'startWord' | 'endWord' | 'quoteText'
> & { note?: string; color?: AnnotationColor; isPublic?: boolean };
export type UpdateAnnotation = { note?: string; color?: AnnotationColor; isPublic?: boolean };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init);
  if (!response.ok) throw new Error(`Annotation request failed (${response.status})`);
  return response.json() as Promise<T>;
}
const pathFor = (id: string) => `/api/annotations/${encodeURIComponent(id)}`;
const json = (method: string, value: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(value),
});
export function listAnnotations(
  collectionId: string,
  lessonId?: string,
): Promise<{ items: ReaderAnnotation[]; canSharePublic?: boolean }> {
  const query = new URLSearchParams({ collectionId });
  if (lessonId) query.set('lessonId', lessonId);
  return request(`/api/annotations?${query}`);
}
export function createAnnotation(payload: CreateAnnotation): Promise<ReaderAnnotation> {
  return request('/api/annotations', json('POST', payload));
}
export function updateAnnotation(id: string, payload: UpdateAnnotation): Promise<ReaderAnnotation> {
  return request(pathFor(id), json('PATCH', payload));
}
export function deleteAnnotation(id: string): Promise<{ ok: boolean }> {
  return request(pathFor(id), { method: 'DELETE' });
}
export function listPublicAnnotations(
  collectionId: string,
  lessonId: string,
): Promise<{ items: PublicAnnotation[] }> {
  return request(`/api/annotations/public?${new URLSearchParams({ collectionId, lessonId })}`);
}
export function reportAnnotation(id: string, reason: string): Promise<{ ok: boolean }> {
  return request(`${pathFor(id)}/report`, json('POST', { reason }));
}
export function blockAnnotationUser(userId: string): Promise<{ ok: boolean }> {
  return request(`/api/annotations/block/${encodeURIComponent(userId)}`, { method: 'POST' });
}
const COMMUNITY_KEY = 'readfox-show-community-notes';
export function getShowCommunityNotes(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(COMMUNITY_KEY) === 'true';
  } catch {
    return false;
  }
}
export function setShowCommunityNotes(value: boolean): void {
  try {
    window.localStorage.setItem(COMMUNITY_KEY, String(value));
  } catch {
    /* storage is unavailable */
  }
}
export function exportAnnotationsMarkdown(bookTitle: string, items: ReaderAnnotation[]): string {
  const heading = bookTitle.replace(/[\r\n]+/g, ' ');
  return (
    [
      `# ${heading}`,
      ...items.map(
        (item) =>
          `> ${item.quoteText.replace(/\r?\n/g, '\n> ')}\n\n${item.note ? `${item.note}\n\n` : ''}${item.createdAt.slice(0, 10)}`,
      ),
    ].join('\n\n---\n\n') + '\n'
  );
}
