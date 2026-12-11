import { createSlicerClient, type SlicerClient } from '../slicer/client';
import type { CustomerSlicingProfile, CustomPrintMeasurements } from '../types';
import { partGrams, type ModelPart } from './modelParts';

/** The browser's slicer, shared by every model of the request (one Web Worker). */
let shared: SlicerClient | null = null;
export const customSlicer = () => (shared ??= createSlicerClient());

/**
 * Slices one copy of a customer's model with their profile: every plate of a slicer project (the
 * shop prints them all), added up. Reports progress from 0 to 1.
 */
export async function sliceCustomModel(
  client: SlicerClient,
  file: File,
  plates: number[] | undefined,
  parts: ModelPart[],
  profile: CustomerSlicingProfile,
  onProgress: (fraction: number) => void,
): Promise<CustomPrintMeasurements> {
  const bytes = await file.arrayBuffer();
  const ids = plates && plates.length > 0 ? plates : [1];
  let seconds = 0;
  let grams = 0;
  const perExtruder = new Map<number, number>();
  for (const [index, plate] of ids.entries()) {
    const { result } = await client.slice(bytes, file.name, {
      useProjectSettings: false,
      printer: profile.printer,
      process: profile.process,
      filament: profile.filament,
      support: profile.support ? 'on' : 'off',
      plate,
      copies: 1,
      scale: profile.scale,
      calibration: true,
      overrides: {},
      gcode: false,
    }, (_stage, fraction) => onProgress((index + fraction) / ids.length));
    seconds += result.time_s;
    grams += result.weight_g;
    for (const { extruder, weight_g } of result.per_extruder) perExtruder.set(extruder, (perExtruder.get(extruder) ?? 0) + weight_g);
  }
  onProgress(1);
  return {
    printMinutes: Math.round(seconds / 6) / 10,
    parts: partGrams(parts, [...perExtruder].map(([extruder, weight_g]) => ({ extruder, weight_g })), grams),
  };
}
