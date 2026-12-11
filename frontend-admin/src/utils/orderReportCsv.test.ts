import { expect, it } from 'vitest';
import { orderReportCsv } from './orderReportCsv';

it('exports aggregate values and escapes CSV and spreadsheet formula characters', () => {
  const csv = orderReportCsv({
    orderCount: 2, cancelledCount: 1, unpricedCount: 1, totals: [{ currency: 'USD', amount: 12.5 }],
    daily: [{ date: '2026-01-01', count: 2 }],
    products: [{ productId: 'vase', productName: '  =SUM("1,2")', quantity: 3 }],
  });
  expect(csv).toContain('"summary","unpriced","","1",""');
  expect(csv).toContain('"order_value","","","12.5","USD"');
  expect(csv).toContain('"product_quantity","vase","\'  =SUM(""1,2"")","3",""');
  expect(csv.startsWith('\uFEFF')).toBe(true);
});
