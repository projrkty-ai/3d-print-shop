export { LOCALE } from './i18n';
export * from '../../shared/domain/config';

/** Larger customer models keep their first thumbnail: re-reading them for every color change would be slow. */
export const RECOLOR_MAX_BYTES = 20 * 1024 * 1024;
/** Search query length accepted by `GET /model-search`. */
export const MODEL_SEARCH_QUERY = { min: 2, max: 100 } as const;
