import { apiUrl } from './api-base';

export function assetUrl(source: string): string {
  return source.startsWith('/api/assets/') || source.startsWith('/api/import/photo-assets/')
    ? apiUrl(source)
    : source;
}
