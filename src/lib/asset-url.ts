import { apiUrl } from './api-base';

export function assetUrl(source: string): string {
  return source.startsWith('/api/assets/') ? apiUrl(source) : source;
}
