import type { Language } from './types';

export function languageOf(path: string): Language | null {
  if (path.endsWith('.go')) return 'go';
  if (/\.pyi?$/.test(path)) return 'python';
  if (/\.(pl|pm|t|psgi)$/.test(path)) return 'perl';
  return null;
}
