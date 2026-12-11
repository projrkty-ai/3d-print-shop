export { defaultExtrudedTextLayout, DEFAULT_TEXT_LAYOUT, DEFAULT_TEXTURE_LAYOUT, decorationLayoutFor } from '../../../../shared/domain/utils/decorationLayout';
import { decorationLayoutErrors as sharedLayoutErrors } from '../../../../shared/domain/utils/decorationLayout';
import { t } from '../../i18n';
import type { DecorationLayout } from '../types';

export function decorationLayoutErrors(layout: DecorationLayout | undefined): string[] {
  return sharedLayoutErrors(layout, {
    text: t('text'), texture: t('texture'),
    horizontalAlignment: t('horizontalAlignment'), verticalAlignment: t('verticalAlignment'),
    layoutPositionError: (label, axis) => t('position', label, t(axis === 'centerX' ? 'horizontal' : 'vertical')),
    textureDimensionError: (axis) => t('textureDimension', t(axis)),
    extrudedPosition: (axis, maxMm) => t('extrudedPosition', axis, maxMm),
    extrudedRotation: t('extrudedRotation'), extrudedTilt: t('extrudedTilt'),
    extrudedSize: (min, max) => t('extrudedSize', min, max),
    extrudedDepth: (min, max) => t('extrudedDepth', min, max),
    extrudedSpacing: (min, max) => t('extrudedSpacing', min, max),
  });
}
