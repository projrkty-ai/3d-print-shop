import { summarizeConfiguration as summarizeSharedConfiguration } from '../../domain/utils/orderLines';
export type { ConfigurationSummary } from '../../domain/utils/orderLines';
import type { Product, Customization } from '@app/types';
import { t } from '@app/i18n';
import { formatDimensions } from '@app/utils/sizing';

export function summarizeConfiguration(product: Product, customization: Customization) {
  return summarizeSharedConfiguration(product, customization, { formatDimensions, original: t('Original'), multiColor: t('Multi-color') });
}
