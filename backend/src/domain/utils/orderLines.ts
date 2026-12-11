import { summarizeConfiguration as summarizeSharedConfiguration } from '../../../../shared/domain/utils/orderLines';
export type { ConfigurationSummary } from '../../../../shared/domain/utils/orderLines';
import type { Product, Customization } from '../types';
import { t } from '../../i18n';
import { formatDimensions } from './sizing';

export function summarizeConfiguration(product: Product, customization: Customization) {
  return summarizeSharedConfiguration(product, customization, { formatDimensions, original: t('original'), multiColor: t('multiColor') });
}
