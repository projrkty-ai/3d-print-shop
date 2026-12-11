import { createValidation } from '../../domain/utils/validation';
import { modelDimensionError, modelVolumeError, colorNameError, colorHexError, colorPriceError, colorPartNameError, engravingMaxLinesError, engravingLinesError, engravingLengthError } from '@app/utils/sharedMessages';
import { t } from '@app/i18n';
import { AXIS_LABELS } from '@app/utils/sizing';
import { decorationLayoutErrors } from '@app/utils/decorationLayout';

export const { customizationEngravingErrors, validateProduct, validateEngraving } = createValidation({
  axisLabels: AXIS_LABELS, decorationLayoutErrors,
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
});
