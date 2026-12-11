import type { OrderReport } from '../types';

function csvCell(value: string | number): string {
  let text = String(value);
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function orderReportCsv(report: OrderReport): string {
  const rows: (string | number)[][] = [
    ['section', 'key', 'name', 'value', 'currency'],
    ['summary', 'orders', '', report.orderCount, ''],
    ['summary', 'cancelled', '', report.cancelledCount, ''],
    ['summary', 'unpriced', '', report.unpricedCount, ''],
    ...report.totals.map(({ currency, amount }) => ['order_value', '', '', amount, currency]),
    ...report.daily.map(({ date, count }) => ['daily_orders', date, '', count, '']),
    ...report.products.map(({ productId, productName, quantity }) => ['product_quantity', productId, productName, quantity, '']),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
