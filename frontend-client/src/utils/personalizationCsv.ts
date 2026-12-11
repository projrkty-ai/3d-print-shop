import type { Customization, Product } from '../types';
import { normalizeCustomizationText } from './customization';
import { customizationEngravingErrors } from './validation';
import { validateDimensions } from './sizing';
import { includedProductPlates, plateParts } from './meshPlates';
import { configurationFeatureErrors } from '../../../shared/domain/utils/productFeatures';
import { t } from '../i18n';

export const PERSONALIZATION_MAX_ROWS = 50;
export const PERSONALIZATION_MAX_BYTES = 64 * 1024;
export interface PersonalizationRow { row: number; text: string; colorId: string; customization: Customization; errors: string[] }

/** Strict CSV, with quoted commas/newlines and escaped quotes; no partial import on malformed input. */
function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; }
      } else cell += ch;
    } else if (ch === '"') {
      if (cell || closed) throw new Error(t('Unexpected quote in CSV.'));
      quoted = true;
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      row.push(cell); cell = ''; closed = false;
      if (ch !== ',') {
        rows.push(row); row = [];
        if (ch === '\r' && input[i + 1] === '\n') i++;
        if (rows.length > PERSONALIZATION_MAX_ROWS + 1) throw new Error(t('CSV exceeds 50 personalized units.'));
      }
    } else {
      if (closed) throw new Error(t('Unexpected text after a quoted CSV field.'));
      cell += ch;
    }
  }
  if (quoted) throw new Error(t('Unclosed quoted CSV field.'));
  if (cell || row.length || closed) { row.push(cell); rows.push(row); }
  return rows;
}

export function parsePersonalizationCsv(input: string, product: Product, base: Customization): PersonalizationRow[] {
  if (new TextEncoder().encode(input).length > PERSONALIZATION_MAX_BYTES) throw new Error(t('CSV exceeds 64 KiB.'));
  const records = parseCsv(input.replace(/^\uFEFF/, ''));
  const header = records.shift()?.map((field) => field.trim().toLowerCase()) ?? [];
  if (header.length < 1 || header.length > 2 || header[0] !== 'text' || (header.length === 2 && header[1] !== 'colorid')) {
    throw new Error(t('Use the header text,colorId (colorId is optional).'));
  }
  if (!records.length || records.length > PERSONALIZATION_MAX_ROWS) throw new Error(t('CSV must contain 1–50 personalized units.'));
  return records.map((fields, index) => {
    const [text = '', rawColor = ''] = fields;
    const colorId = rawColor.trim();
    const errors: string[] = [];
    if (fields.length !== header.length) errors.push(t('Incorrect number of columns.'));
    if (!product.engraving.enabled) errors.push(t('This product does not support lettering.'));
    if (!text.trim()) errors.push(t('Text is required.'));
    if (colorId && !product.colors.some((color) => color.id === colorId)) errors.push(t('Color ID "{value0}" is not approved.', { value0: colorId }));
    const appearance = { engravingText: text, ...(colorId && { colorId }) };
    const rootParts = colorId ? Object.fromEntries((product.mesh?.parts ?? []).map((part) => [part.key, colorId])) : { ...base.partColors };
    const plates = includedProductPlates(product);
    const customization = normalizeCustomizationText({
      ...base, ...appearance, partColors: rootParts,
      dimensions: { ...base.dimensions },
      plates: Object.fromEntries(Object.entries(base.plates).map(([id, surface]) => {
        const plate = plates.find((entry) => String(entry.id) === id);
        return [id, {
          ...surface, ...appearance,
          partColors: colorId && plate
            ? Object.fromEntries(plateParts(product, plate).map((part) => [part.key, colorId]))
            : { ...surface.partColors },
        }];
      })),
    });
    const dimensionError = validateDimensions(customization.dimensions);
    if (dimensionError) errors.push(dimensionError);
    errors.push(...customizationEngravingErrors(product, customization).map((error) => error.message));
    errors.push(...configurationFeatureErrors(product, customization, undefined, (message) => t(message)));
    return { row: index + 2, text, colorId, customization, errors: [...new Set(errors)] };
  });
}
