/** Color of customer models drawn without a chosen filament. */
export const CUSTOM_MODEL_COLOR = '#9aa6b8';

/** Part key of models without colors of their own. */
export const SINGLE_PART_KEY = 'model';

/** A color part of a customer's model, as read in the browser. */
export interface ModelPart {
  key: string;
  name: string;
  /** The part's color in the file (#rrggbb), or null when the file has none. */
  fileColor: string | null;
  /** Share of the model's material, estimated from surface area; the shares add up to 1. */
  share: number;
}

const roundGrams = (value: number) => Math.round(value * 100) / 100;

/**
 * Grams of every color part from the slicer's filament per extruder: Bambu/Orca projects name their
 * parts after extruders (`filament:N`); single-color models take everything; other color parts are
 * split by their share of the model. Filament of extruders without a part goes to the first part.
 */
export function partGrams(
  parts: Pick<ModelPart, 'key' | 'share'>[], perExtruder: { extruder: number; weight_g: number }[], totalGrams: number,
): { key: string; grams: number }[] {
  if (parts.length === 1) return [{ key: parts[0].key, grams: roundGrams(totalGrams) }];
  const extruderOf = (key: string) => /^filament:(\d+)$/.exec(key)?.[1];
  if (parts.every((part) => extruderOf(part.key))) {
    const grams = new Map(parts.map((part) => [part.key, 0]));
    for (const { extruder, weight_g } of perExtruder) {
      const part = parts.find((candidate) => Number(extruderOf(candidate.key)) === extruder) ?? parts[0];
      grams.set(part.key, grams.get(part.key)! + weight_g);
    }
    return parts.map((part) => ({ key: part.key, grams: roundGrams(grams.get(part.key)!) }));
  }
  return parts.map((part) => ({ key: part.key, grams: roundGrams(totalGrams * part.share) }));
}
