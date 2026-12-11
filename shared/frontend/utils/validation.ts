import { createValidation } from '../../domain/utils/validation';
import { modelDimensionError, modelVolumeError, colorNameError, colorHexError, colorPriceError, colorPartNameError, engravingMaxLinesError, engravingLinesError, engravingLengthError, extrudedLengthError, extrudedLinesError, textureImageError, textureNameError } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { AXIS_LABELS } from '@app/utils/sizing';
import { decorationLayoutErrors } from '@app/utils/decorationLayout';
import { slicingErrors } from '@app/utils/printVariants';
import { scalingErrors } from '@app/utils/scaling';

export const {
  customizationEngravingErrors, customizationExtrudedTextErrors, customizationTextureErrors,
  validateProduct, validateEngraving, validateExtrudedText,
} = createValidation({
  axisLabels: AXIS_LABELS, decorationLayoutErrors, scalingErrors, slicingErrors,
  productFeatureError: (message) => t(message),
  modelDimensionError, modelVolumeError, colorNameError, colorHexError, colorPriceError,
  colorPartNameError, engravingMaxLinesError, engravingLinesError, engravingLengthError,
  nameRequired: t("Name is required."),
  basePrice: t("Base price must be 0 or more."),
  productionDays: t("Production time must be a whole number of days."),
  fixedFee: t("Fixed fee must be 0 or more."),
  excessiveFee: t("Fixed fee can't be more than the price at original size."),
  modelVolume: t("Model volume must be greater than 0 cm³."),
  addColor: t("Add at least one color."),
  duplicateColorIds: t("Color IDs must be unique."),
  duplicatePlateIds: t("Plate IDs must be unique."),
  duplicatePartKeys: t("Part keys must be unique."),
  negativeConfigurationPrice: t("Color discounts must not make a configuration price negative."),
  invalidPlateMeasurements: t("Selected plate measurements must have positive dimensions, fit the printer, and have a valid solid volume."),
  choosePlates: t("Choose at least one valid, distinct plate for this product."),
  engravingLength: t("Engraving max length must be a whole number of at least 1."),
  engravingPrice: t("Engraving price must be 0 or more."),
  engravingFont: t("Pick at least one engraving font."),
  coloredPrice: t("Colored text surcharge must be 0 or more."),
  texturePrice: t("Texture price must be 0 or more."),
  singleLine: t("Engraving must fit on a single line."),
  engravingCharacters: t("Use letters, numbers, spaces and basic punctuation (. , ! ? ' & - # @ : +) only."),
  textureName: textureNameError, textureImage: textureImageError,
  textureIds: t("Each shop texture needs a unique id."),
  textureSource: t("Offer at least one shop texture or let customers upload their own picture."),
  textureUnavailable: t("The chosen texture is no longer available. Please configure the product again."),
  customTextureUnavailable: t("Your own texture pictures are no longer accepted for this product. Please configure it again."),
  extrudedDefault: t("3D lettering suggested text:"),
  extrudedLines: extrudedLinesError, extrudedLength: extrudedLengthError,
  extrudedCharacters: t("3D lettering supports Latin letters (including accents), numbers, spaces and basic punctuation (. , ! ? ' & - # @ : +) only."),
});
