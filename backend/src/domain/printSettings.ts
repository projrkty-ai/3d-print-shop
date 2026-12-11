import {
  layerFitsNozzle, validatePrintSettings as sharedValidatePrintSettings,
} from '../../../shared/domain/utils/printSettings';
import { t } from '../i18n';
import type { CustomerProfiles, FilamentColor, FilamentType, LayerHeightOption, NozzleOption, PrintSettings } from './types';

export {
  LAYER_HEIGHT_MM, NOZZLE_DIAMETER_MM, PRINT_SETTINGS_LIMITS, layerFitsNozzle, layerHeightRange,
} from '../../../shared/domain/utils/printSettings';

/**
 * Every printer, process and filament preset bundled with the slicer (`profiles/`, the Snapmaker U1
 * family): what customers may choose from until the admin narrows it down.
 */
export const SEED_PROFILES: CustomerProfiles = {
  printers: ['Snapmaker U1 (0.2 nozzle)', 'Snapmaker U1 (0.4 nozzle)', 'Snapmaker U1 (0.4+0.6 nozzle)', 'Snapmaker U1 (0.6 nozzle)', 'Snapmaker U1 (0.8 nozzle)'],
  processes: [
    '0.10 Standard @Snapmaker U1 (0.2 nozzle)', '0.20 Standard @Snapmaker U1 (0.4 nozzle)', '0.20 Standard @Snapmaker U1 (0.4+0.6 nozzle)',
    '0.20 Standard @Snapmaker U1 (0.6 nozzle)', '0.30 Standard @Snapmaker U1 (0.6 nozzle)', '0.40 Standard @Snapmaker U1 (0.8 nozzle)',
  ],
  filaments: ['Generic PLA @System', 'Generic PLA @U1 0.2 nozzle', 'Generic PLA @U1 0.4 nozzle', 'Generic PLA @U1 0.6 nozzle', 'Generic PLA @U1 0.8 nozzle'],
};

const mm = (value: number) => String(Math.round(value * 1000) / 1000);

/** Problems with the print options, reported all at once like product problems. */
export const validatePrintSettings = (settings: Omit<PrintSettings, 'updatedAt'>) => sharedValidatePrintSettings(settings, {
  nozzleLabel: (diameter) => t('nozzleLabel', diameter),
  layerLabel: (height) => t('layerLabel', height),
  nozzleWithoutLayers: (name, min, max) => t('nozzleWithoutLayers', name, min, max),
  addNozzle: t('addNozzle'),
  nozzleIds: t('nozzleIds'),
  nozzleDuplicates: t('nozzleDuplicates'),
  nozzleDiameter: (name, min, max) => t('nozzleDiameter', name, min, max),
  priceMultiplier: (name) => t('priceMultiplier', name),
  addLayerHeight: t('addLayerHeight'),
  layerHeightIds: t('layerHeightIds'),
  layerHeightDuplicates: t('layerHeightDuplicates'),
  layerHeight: (name, min, max) => t('layerHeight', name, min, max),
  defaultNozzle: t('defaultNozzle'),
  defaultLayerHeight: t('defaultLayerHeight'),
  defaultsDontFit: t('defaultsDontFit'),
  profilesEmpty: t('profilesEmpty'),
  profileNames: t('profileNames'),
  addFilament: t('addFilament'),
  filamentIds: t('filamentIds'),
  filamentNumber: (number) => t('filamentNumber', number),
  filamentName: (number) => t('filamentName', number),
  filamentPrice: (name) => t('filamentPrice', name),
  filamentDensity: (name) => t('filamentDensity', name),
  filamentColors: (name) => t('filamentColors', name),
  filamentColorIds: (name) => t('filamentColorIds', name),
  filamentColorName: (name, number) => t('filamentColorName', name, number),
  colorHex: (name, hex) => t('colorHex', name, hex),
});

const color = (id: string, name: string, hex: string): FilamentColor => ({ id, name, hex });
const nozzle = (diameterMm: number, priceMultiplier: number): NozzleOption =>
  ({ id: `nozzle-${mm(diameterMm).replace('.', '-')}`, diameterMm, priceMultiplier });
const layer = (heightMm: number, priceMultiplier: number): LayerHeightOption =>
  ({ id: `layer-${mm(heightMm).replace('.', '-')}`, heightMm, priceMultiplier });

/**
 * Example options for a new shop: four common nozzles, layer heights covering each of them, and
 * four filaments with typical prices. Multipliers follow print time: thin layers and small
 * nozzles are slow, so they cost more.
 */
export function createSeedPrintSettings(now = new Date().toISOString()): PrintSettings {
  const nozzles = [nozzle(0.2, 1.3), nozzle(0.4, 1), nozzle(0.6, 0.9), nozzle(0.8, 0.85)];
  const layerHeights = [
    layer(0.08, 2), layer(0.12, 1.5), layer(0.16, 1.2), layer(0.2, 1), layer(0.24, 0.9), layer(0.28, 0.8),
    layer(0.32, 0.75), layer(0.4, 0.7), layer(0.48, 0.65), layer(0.56, 0.6),
  ];
  const filaments: FilamentType[] = [
    {
      id: 'pla', name: 'PLA', description: 'Everyday material: crisp details, matte finish, for indoor use.',
      pricePerKg: 80, densityGPerCm3: 1.24,
      colors: [
        color('black', 'Black', '#1c1c1e'), color('white', 'White', '#f4f4f2'), color('gray', 'Gray', '#8a8d91'),
        color('red', 'Red', '#c62828'), color('orange', 'Orange', '#ef6c00'), color('yellow', 'Yellow', '#f9c80e'),
        color('green', 'Green', '#2e7d32'), color('blue', 'Blue', '#1e5bb8'),
      ],
    },
    {
      id: 'petg', name: 'PETG', description: 'Tough, slightly flexible and heat resistant; good for functional parts.',
      pricePerKg: 100, densityGPerCm3: 1.27,
      colors: [
        color('black', 'Black', '#1c1c1e'), color('white', 'White', '#f4f4f2'),
        color('clear', 'Translucent', '#d9e7ef'), color('blue', 'Blue', '#1e5bb8'), color('orange', 'Orange', '#ef6c00'),
      ],
    },
    {
      id: 'silk-pla', name: 'Silk PLA', description: 'Glossy metallic look for decorative prints.',
      pricePerKg: 120, densityGPerCm3: 1.24,
      colors: [color('gold', 'Gold', '#c9a227'), color('silver', 'Silver', '#c0c4c8'), color('copper', 'Copper', '#b87333')],
    },
    {
      id: 'tpu', name: 'TPU 95A', description: 'Flexible, rubber-like; for grips, bumpers and seals.',
      pricePerKg: 160, densityGPerCm3: 1.21,
      colors: [color('black', 'Black', '#1c1c1e'), color('white', 'White', '#f4f4f2'), color('red', 'Red', '#c62828')],
    },
  ];
  return {
    profiles: structuredClone(SEED_PROFILES),
    nozzles, defaultNozzleId: 'nozzle-0-4', layerHeights, defaultLayerHeightId: 'layer-0-2', filaments, updatedAt: now,
  };
}

/** Print options as saved by the first version: named qualities and prices per gram. */
interface LegacyPrintSettings {
  qualities: { id: string; layerHeightMm: number; priceMultiplier: number }[];
  defaultQualityId: string;
  filaments: (Omit<FilamentType, 'pricePerKg'> & { pricePerGram: number })[];
  updatedAt: string;
}

/**
 * Converts options saved in the first format, keeping the shop's filaments and colors: prices per
 * gram become prices per kilogram, qualities become layer heights (nozzle 0.4 mm). Current documents
 * are returned unchanged; null when `stored` is neither.
 */
export function upgradePrintSettings(stored: unknown): PrintSettings | null {
  const value = stored as Partial<PrintSettings & LegacyPrintSettings> | null;
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value.nozzles) && Array.isArray(value.layerHeights)) {
    // Settings saved before slicing profiles offer every bundled preset.
    return value.profiles ? (value as PrintSettings) : { ...(value as PrintSettings), profiles: structuredClone(SEED_PROFILES) };
  }
  if (!Array.isArray(value.qualities) || !Array.isArray(value.filaments)) return null;
  const legacy = value as LegacyPrintSettings;
  const seed = createSeedPrintSettings(legacy.updatedAt);
  const standard = seed.nozzles.find((n) => n.id === seed.defaultNozzleId)!;
  const layerHeights = legacy.qualities.map((q) => ({ id: q.id, heightMm: q.layerHeightMm, priceMultiplier: q.priceMultiplier }))
    .filter((l) => layerFitsNozzle(l.heightMm, standard.diameterMm));
  const defaultLayer = layerHeights.find((l) => l.id === legacy.defaultQualityId) ?? layerHeights[0];
  return {
    profiles: structuredClone(SEED_PROFILES),
    nozzles: [standard],
    defaultNozzleId: standard.id,
    layerHeights: defaultLayer ? layerHeights : seed.layerHeights,
    defaultLayerHeightId: defaultLayer?.id ?? seed.defaultLayerHeightId,
    filaments: legacy.filaments.map(({ pricePerGram, ...filament }) => ({ ...filament, pricePerKg: Math.round(pricePerGram * 1000 * 100) / 100 })),
    updatedAt: legacy.updatedAt,
  };
}
