import { getLibraryCatalog, peekLibraryCatalog } from './data-layer';

export function cachedCatalog(language: string) {
  return peekLibraryCatalog(language) ?? null;
}

export const loadCatalog = getLibraryCatalog;
