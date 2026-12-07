import type { ArticleDescription, ReadingFeedArticle } from '@/lib/data-layer';

export const FEED_TOPICS = ['news', 'travel', 'science'] as const;
export type FeedTopic = (typeof FEED_TOPICS)[number];
export const ARTICLE_PAGE_SIZE = 24;
export const hasReadingFeed = (language: string) =>
  language === 'en' || language === 'fr' || language === 'zh' || language === 'es';

export function articlePageCount(page: { scope: string; count: number }, scope: string): number {
  return page.scope === scope ? page.count : ARTICLE_PAGE_SIZE;
}

export function mergeFeed(groups: readonly ReadingFeedArticle[][]): ReadingFeedArticle[] {
  const articles = new Map<string, ReadingFeedArticle>();
  for (const group of groups) {
    for (const article of group) {
      const existing = articles.get(article.id);
      if (!existing || Date.parse(article.publishedAt) > Date.parse(existing.publishedAt))
        articles.set(article.id, article);
    }
  }
  return [...articles.values()].sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.id.localeCompare(b.id),
  );
}

export function matchesArticle(
  article: ReadingFeedArticle,
  description: ArticleDescription | undefined,
  query: string,
  level: string,
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return (
    (level === 'all' || article.level === level) &&
    [article.title, article.source, article.author, description?.title, description?.summary].some(
      (text) => text?.toLocaleLowerCase().includes(needle),
    )
  );
}
