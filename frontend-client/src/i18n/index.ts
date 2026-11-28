import { createTranslator, localeFor, resolveLanguage } from './translator';

export function getStoredLanguage(): 'en' | 'pl' {
  try {
    const stored = localStorage.getItem('printforge.language');
    if (stored === 'en' || stored === 'pl') return stored;
  } catch { /* Storage unavailable. */ }
  return resolveLanguage(import.meta.env.VITE_APP_LANGUAGE);
}
export function setStoredLanguage(language: 'en' | 'pl'): void {
  try { localStorage.setItem('printforge.language', language); } catch { /* Storage unavailable. */ }
}

export const LANGUAGE = getStoredLanguage();
export const LOCALE = localeFor(LANGUAGE);
export const t = createTranslator(LANGUAGE);
