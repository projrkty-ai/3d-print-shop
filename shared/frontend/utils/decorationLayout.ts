export { defaultExtrudedTextLayout, DEFAULT_TEXT_LAYOUT, DEFAULT_TEXTURE_LAYOUT, decorationLayoutFor } from '../../domain/utils/decorationLayout';
import { decorationLayoutErrors as sharedLayoutErrors } from '../../domain/utils/decorationLayout';
import {
  extrudedDepthError, extrudedPositionError, extrudedSizeError, extrudedSpacingError, layoutPositionError, textureDimensionError,
} from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import type { DecorationLayout } from '@app/types';

export function decorationLayoutErrors(layout: DecorationLayout | undefined): string[] {
  return sharedLayoutErrors(layout, {
    text: t("Text"), texture: t("Texture"),
    horizontalAlignment: t("Choose a valid horizontal text alignment."),
    verticalAlignment: t("Choose a valid vertical text alignment."),
    layoutPositionError, textureDimensionError,
    extrudedPosition: extrudedPositionError,
    extrudedRotation: t("3D lettering: rotation must be between −360 and 360 degrees."),
    extrudedTilt: t("3D lettering: tilt must be between 0 and 90 degrees."),
    extrudedSize: extrudedSizeError, extrudedDepth: extrudedDepthError, extrudedSpacing: extrudedSpacingError,
  });
}
