import { createValidation } from '../../../../shared/domain/utils/validation';
import { t, tText } from '../../i18n';
import { AXIS_LABELS } from './sizing';
import { decorationLayoutErrors } from './decorationLayout';
import { slicingErrors } from './printVariants';
import { scalingErrors } from './scaling';

export const {
  customizationEngravingErrors, customizationExtrudedTextErrors, customizationTextureErrors,
  validateProduct, validateEngraving, validateExtrudedText,
} = createValidation({
  axisLabels: AXIS_LABELS, decorationLayoutErrors, scalingErrors, slicingErrors,
  productFeatureError: tText,
  modelDimensionError: (label, min, max) => t('modelDimension', label, min, max),
  modelVolumeError: (volume, box) => t('excessiveVolume', volume, box.toFixed(1)),
  colorNameError: (index) => t('colorName', index),
  colorHexError: (name, hex) => t('colorHex', name, hex),
  colorPriceError: (name) => t('colorPrice', name),
  colorPartNameError: (index) => t('partName', index),
  engravingMaxLinesError: (max) => t('engravingLines', max),
  engravingLinesError: (max) => t('maxLines', max),
  engravingLengthError: (max) => t('maxCharacters', max),
  nameRequired: t('nameRequired'),
  basePrice: t('basePrice'),
  productionDays: t('productionDays'),
  fixedFee: t('fixedFee'),
  excessiveFee: t('excessiveFee'),
  modelVolume: t('modelVolume'),
  addColor: t('addColor'),
  duplicateColorIds: t('duplicateColorIds'),
  duplicatePlateIds: t('duplicatePlateIds'),
  duplicatePartKeys: t('duplicatePartKeys'),
  negativeConfigurationPrice: t('negativeConfigurationPrice'),
  invalidPlateMeasurements: t('invalidPlateMeasurements'),
  choosePlates: t('choosePlates'),
  engravingLength: t('engravingLength'),
  engravingPrice: t('engravingPrice'),
  engravingFont: t('engravingFont'),
  coloredPrice: t('coloredPrice'),
  texturePrice: t('texturePrice'),
  singleLine: t('singleLine'),
  engravingCharacters: t('engravingCharacters'),
  textureName: (index) => t('textureName', index),
  textureImage: (name) => t('textureImage', name),
  textureIds: t('textureIds'),
  textureSource: t('textureSource'),
  textureUnavailable: t('textureUnavailable'),
  customTextureUnavailable: t('customTextureUnavailable'),
  extrudedDefault: t('extrudedDefault'),
  extrudedLines: (max) => t('extrudedLines', max),
  extrudedLength: (max) => t('extrudedLength', max),
  extrudedCharacters: t('extrudedCharacters'),
});
