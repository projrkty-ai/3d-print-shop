import type { ItemModel, Order, OrderItemSummary } from '../types';

/** What an order line prints: the product, the uploaded file or the project's model. */
export function itemName(model: ItemModel | OrderItemSummary['model'], project?: Pick<NonNullable<Order['project']>, 'title'>): string {
  switch (model.source) {
    case 'catalog': return model.productName;
    case 'printOnDemand': return model.title;
    case 'upload': return model.fileName;
    case 'project': return model.file?.name ?? project?.title ?? '';
  }
}
