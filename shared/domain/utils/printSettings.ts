import type { PrintSettings } from '../types';

/** Upper bounds that keep the settings sane (and the customer's pickers usable). */
export const PRINT_SETTINGS_LIMITS = { nozzles: 10, layerHeights: 20, filaments: 30, colors: 40, profilePresets: 30 } as const;

export const NOZZLE_DIAMETER_MM = { min: 0.1, max: 2 } as const;
export const LAYER_HEIGHT_MM = { min: 0.02, max: 1.6 } as const;

/** Layer heights a nozzle can print: from a quarter of its diameter to 0.8 × its diameter. */
export function layerHeightRange(diameterMm: number): { min: number; max: number } {
  return { min: diameterMm / 4, max: diameterMm * 0.8 };
}

/** Tolerates float noise such as 0.4 × 0.8 = 0.32000000000000006. */
export function layerFitsNozzle(heightMm: number, diameterMm: number): boolean {
  const { min, max } = layerHeightRange(diameterMm);
  return heightMm >= min - 1e-9 && heightMm <= max + 1e-9;
}

const HEX = /^#[0-9a-f]{6}$/i;
const mm = (value: number) => String(Math.round(value * 1000) / 1000);

export interface PrintSettingsLabels {
  nozzleLabel: (diameter: string) => string;
  layerLabel: (height: string) => string;
  nozzleWithoutLayers: (name: string, min: string, max: string) => string;
  addNozzle: string;
  nozzleIds: string;
  nozzleDuplicates: string;
  nozzleDiameter: (name: string, min: number, max: number) => string;
  priceMultiplier: (name: string) => string;
  addLayerHeight: string;
  layerHeightIds: string;
  layerHeightDuplicates: string;
  layerHeight: (name: string, min: number, max: number) => string;
  defaultNozzle: string;
  defaultLayerHeight: string;
  defaultsDontFit: string;
  profilesEmpty: string;
  profileNames: string;
  addFilament: string;
  filamentIds: string;
  filamentNumber: (number: number) => string;
  filamentName: (number: number) => string;
  filamentPrice: (name: string) => string;
  filamentDensity: (name: string) => string;
  filamentColors: (name: string) => string;
  filamentColorIds: (name: string) => string;
  filamentColorName: (name: string, number: number) => string;
  colorHex: (name: string, hex: string) => string;
}

/**
 * Business rules for the print options, reported all at once like product problems: unique ids
 * and values, sensible sizes, positive prices and densities, defaults that exist and fit each
 * other, a layer height for every nozzle, and at least one filament with a color, so customers
 * always have something valid to choose.
 */
export function validatePrintSettings(settings: Omit<PrintSettings, 'updatedAt'>, labels: PrintSettingsLabels): string[] {
  const problems: string[] = [];
  const unique = (values: (string | number)[]) => new Set(values).size === values.length;
  const multiplierOk = (value: number) => value > 0 && value <= 10;

  if (settings.nozzles.length === 0) problems.push(labels.addNozzle);
  if (!unique(settings.nozzles.map((n) => n.id))) problems.push(labels.nozzleIds);
  if (!unique(settings.nozzles.map((n) => n.diameterMm))) problems.push(labels.nozzleDuplicates);
  settings.nozzles.forEach((nozzle) => {
    const label = labels.nozzleLabel(mm(nozzle.diameterMm));
    if (!(nozzle.diameterMm >= NOZZLE_DIAMETER_MM.min && nozzle.diameterMm <= NOZZLE_DIAMETER_MM.max)) {
      problems.push(labels.nozzleDiameter(label, NOZZLE_DIAMETER_MM.min, NOZZLE_DIAMETER_MM.max));
    }
    if (!multiplierOk(nozzle.priceMultiplier)) problems.push(labels.priceMultiplier(label));
  });

  if (settings.layerHeights.length === 0) problems.push(labels.addLayerHeight);
  if (!unique(settings.layerHeights.map((l) => l.id))) problems.push(labels.layerHeightIds);
  if (!unique(settings.layerHeights.map((l) => l.heightMm))) problems.push(labels.layerHeightDuplicates);
  settings.layerHeights.forEach((layer) => {
    const label = labels.layerLabel(mm(layer.heightMm));
    if (!(layer.heightMm >= LAYER_HEIGHT_MM.min && layer.heightMm <= LAYER_HEIGHT_MM.max)) {
      problems.push(labels.layerHeight(label, LAYER_HEIGHT_MM.min, LAYER_HEIGHT_MM.max));
    }
    if (!multiplierOk(layer.priceMultiplier)) problems.push(labels.priceMultiplier(label));
  });

  // Every nozzle must leave the customer at least one layer height to choose.
  for (const nozzle of settings.nozzles) {
    if (settings.layerHeights.length > 0 && !settings.layerHeights.some((l) => layerFitsNozzle(l.heightMm, nozzle.diameterMm))) {
      const { min, max } = layerHeightRange(nozzle.diameterMm);
      problems.push(labels.nozzleWithoutLayers(labels.nozzleLabel(mm(nozzle.diameterMm)), mm(min), mm(max)));
    }
  }
  const defaultNozzle = settings.nozzles.find((n) => n.id === settings.defaultNozzleId);
  const defaultLayer = settings.layerHeights.find((l) => l.id === settings.defaultLayerHeightId);
  if (settings.nozzles.length > 0 && !defaultNozzle) problems.push(labels.defaultNozzle);
  if (settings.layerHeights.length > 0 && !defaultLayer) problems.push(labels.defaultLayerHeight);
  if (defaultNozzle && defaultLayer && !layerFitsNozzle(defaultLayer.heightMm, defaultNozzle.diameterMm)) {
    problems.push(labels.defaultsDontFit);
  }

  if (settings.profiles) {
    const { printers, processes, filaments } = settings.profiles;
    if (printers.length === 0 || processes.length === 0 || filaments.length === 0) problems.push(labels.profilesEmpty);
    if ([printers, processes, filaments].some((list) => !unique(list) || list.some((name) => !name.trim()))) problems.push(labels.profileNames);
  }

  if (settings.filaments.length === 0) problems.push(labels.addFilament);
  if (!unique(settings.filaments.map((f) => f.id))) problems.push(labels.filamentIds);
  settings.filaments.forEach((filament, i) => {
    const label = filament.name.trim() || labels.filamentNumber(i + 1);
    if (!filament.name.trim()) problems.push(labels.filamentName(i + 1));
    if (!(filament.pricePerKg > 0)) problems.push(labels.filamentPrice(label));
    if (!(filament.densityGPerCm3 >= 0.5 && filament.densityGPerCm3 <= 3)) problems.push(labels.filamentDensity(label));
    if (filament.colors.length === 0) problems.push(labels.filamentColors(label));
    if (!unique(filament.colors.map((c) => c.id))) problems.push(labels.filamentColorIds(label));
    filament.colors.forEach((color, j) => {
      if (!color.name.trim()) problems.push(labels.filamentColorName(label, j + 1));
      if (!HEX.test(color.hex)) problems.push(labels.colorHex(color.name || `#${j + 1}`, color.hex));
    });
  });
  return problems;
}
