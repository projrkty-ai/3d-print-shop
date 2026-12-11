import { useState } from 'react';
import { api } from '../../api/client';
import { LoadState } from '../../components/LoadState';
import { locale, t } from '../../i18n';
import { useAdminData } from './useAdminData';
import { orderReportCsv } from '../../utils/orderReportCsv';

export function AdminReportsPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exportError, setExportError] = useState(false);
  const { state, reload } = useAdminData(() => api.getOrderReport(from, to), [from, to]);

  function exportReport() {
    if (state.status !== 'ready') return;
    setExportError(false);
    try {
      const url = URL.createObjectURL(new Blob([orderReportCsv(state.data)], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'order-report.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error('Could not export order report', error);
      setExportError(true);
    }
  }

  return (
    <div className="admin">
      <h1>{t('Order reports')}</h1>
      <p className="muted">{t('Order totals are not confirmed payments. Dates use UTC.')}</p>
      {exportError && <p className="banner banner--error" role="alert">{t('Could not export the report.')}</p>}
      <div className="admin__filters">
        <label className="field"><span>{t('From date')}</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="field"><span>{t('To date')}</span><input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      </div>
      {state.status !== 'ready' ? <LoadState load={state} onRetry={reload} loadingText={t('Loading orders…')} /> : (
        <>
          <button type="button" className="btn btn--ghost" onClick={exportReport}>{t('Export report CSV')}</button>
          <section className="card">
            <h2>{t('Order summary')}</h2>
            <p>{t('Orders')}: {state.data.orderCount} · {t('Cancelled or rejected')}: {state.data.cancelledCount} · {t('Waiting for a price')}: {state.data.unpricedCount}</p>
            {state.data.unpricedCount > 0 && <p className="muted">{t('Orders without a price are counted, but add nothing to the order value.')}</p>}
            <h3>{t('Order value excluding cancellations')}</h3>
            {state.data.totals.length === 0 ? <p>{t('No orders yet.')}</p> : (
              <ul>{state.data.totals.map(({ currency, amount }) => (
                <li key={currency}>{new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount)}</li>
              ))}</ul>
            )}
          </section>
          <section className="card">
            <h2>{t('Orders by day')}</h2>
            <ul>{state.data.daily.map(({ date, count }) => <li key={date}>{date}: {count}</li>)}</ul>
          </section>
          <section className="card">
            <h2>{t('Most ordered products')}</h2>
            <ul>{state.data.products.map(({ productId, productName, quantity }) => (
              <li key={`${productId}:${productName}`}>{productName}: {quantity}</li>
            ))}</ul>
          </section>
        </>
      )}
    </div>
  );
}
