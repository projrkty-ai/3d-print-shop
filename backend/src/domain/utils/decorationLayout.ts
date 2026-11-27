export { DEFAULT_TEXT_LAYOUT, DEFAULT_TEXTURE_LAYOUT, decorationLayoutFor } from '../../../../shared/domain/utils/decorationLayout';
import { decorationLayoutErrors as sharedLayoutErrors } from '../../../../shared/domain/utils/decorationLayout';
import { t } from '../../i18n';
import type { DecorationLayout } from '../types';

export function decorationLayoutErrors(layout: DecorationLayout | undefined): string[] {
  return sharedLayoutErrors(layout, {
    text: t('text'), texture: t('texture'),
    horizontalAlignment: t('horizontalAlignment'), verticalAlignment: t('verticalAlignment'),
    layoutPositionError: (label, axis) => t('position', label, t(axis === 'centerX' ? 'horizontal' : 'vertical')),
    textureDimensionError: (axis) => t('textureDimension', t(axis)),
  });
}
