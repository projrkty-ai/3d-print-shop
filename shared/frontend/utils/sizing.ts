import { AXES, type Axis } from '../../domain/utils/sizing';
export * from '../../domain/utils/sizing';
import { dimensionRequired, dimensionMinimum, dimensionMaximum } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { LOCALE, PRINT_MAX_MM, PRINT_MIN_MM } from '@app/config';
import type { Dimensions } from '@app/types';

export const AXIS_LABELS: Record<Axis, string> = {
  widthMm: t("Width"),
  depthMm: t("Depth"),
  heightMm: t("Height"),
};

/** Returns an error message for a requested print size, or null when it can be printed. */
export function validateDimensions(dims: Dimensions): string | null {
  for (const axis of AXES) {
    const value = dims[axis];
    const label = AXIS_LABELS[axis];
    if (!Number.isFinite(value)) return dimensionRequired(label);
    if (value < PRINT_MIN_MM) return dimensionMinimum(label, PRINT_MIN_MM);
    if (value > PRINT_MAX_MM) {
      return dimensionMaximum(label, PRINT_MAX_MM);
    }
  }
  return null;
}

const mmFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

export function formatDimensions(dims: Dimensions): string {
  return `${AXES.map((axis) => mmFormat.format(dims[axis])).join(' × ')} mm`;
}

const volumeFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const smallVolumeFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

export function formatVolume(cm3: number): string {
  // Tiny prints need the extra digit, otherwise they'd read as "0 cm³".
  return `${(cm3 < 1 ? smallVolumeFormat : volumeFormat).format(cm3)} cm³`;
}
