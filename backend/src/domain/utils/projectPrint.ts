import {
  printSummary as sharedPrintSummary, projectPrintErrors as sharedPrintErrors, projectPrintOptions as sharedPrintOptions,
  quoteProject as sharedQuoteProject, resolvePrintChoice as sharedResolvePrintChoice, type Printable, type ResolvedPrint,
} from '../../../../shared/domain/utils/projectPrint';
import { t } from '../../i18n';
import type { PricingSettings, ProjectPrintChoice, ProjectProduct } from '../types';
import { slicingLabels } from './printVariants';
import { scalingLabels } from './scaling';

export {
  defaultPrint, plateKey, printMeasurements, projectAsProduct, projectSetPricing, projectUsesVariants, type ResolvedPrint,
} from '../../../../shared/domain/utils/projectPrint';

const labels = {
  fixedScale: t('fixedScale'), scaleOutsideRange: (min: number, max: number) => t('scaleOutsideRange', min, max), wholeModel: t('wholeModel'),
};

export const resolvePrintChoice = (product: Printable, choice: ProjectPrintChoice | undefined) => sharedResolvePrintChoice(product, choice, labels);
export const printSummary = (product: ProjectProduct, print: ResolvedPrint) => sharedPrintSummary(product, print, labels);
export const quoteProject = (product: ProjectProduct, settings: PricingSettings, sets: number, choice?: ProjectPrintChoice) =>
  sharedQuoteProject(product, settings, sets, choice, labels);
export const projectPrintOptions = (product: ProjectProduct) => sharedPrintOptions(product, labels);
export const projectPrintErrors = (product: Printable) => sharedPrintErrors(product, {
  printFileSize: t('printFileSize'), scalingNeedsModel: t('scalingNeedsModel'), scaling: scalingLabels, slicing: slicingLabels,
});
