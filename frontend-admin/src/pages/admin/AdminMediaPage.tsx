import { useState } from 'react';
import { api } from '../../api/client';
import { resolveAssetUrl } from '../../api/urls';
import { LoadState } from '../../components/LoadState';
import { formatNumber, t } from '../../i18n';
import { formatDateTime } from './orderDisplay';
import { useAdminData } from './useAdminData';

export function AdminMediaPage() {
  const { state, reload } = useAdminData(() => api.listMedia(), []);
  const [unreferencedOnly, setUnreferencedOnly] = useState(false);
  return (
    <div className="admin">
      <h1>{t('Media library')}</h1>
      <p className="muted">{t('Possible references are checked against saved products only. Unreferenced files may still be used by drafts, external pages, or other systems. Do not delete files based only on this report.')}</p>
      <button type="button" className="btn btn--ghost" onClick={reload}>{t('Refresh')}</button>
      {state.status !== 'ready' ? <LoadState load={state} onRetry={reload} loadingText={t('Loading media…')} /> : (
        <>
          <p>{t('Files without a detected product reference: {0}', state.data.unusedCount)}</p>
          <label><input type="checkbox" checked={unreferencedOnly} onChange={(event) => setUnreferencedOnly(event.target.checked)} /> {t('Show only files without a detected reference')}</label>
          <div className="table-wrap">
            <table className="admin-table">
              <thead><tr><th>{t('Image')}</th><th>{t('Uploaded')}</th><th>{t('Size')}</th><th>{t('Product reference')}</th></tr></thead>
              <tbody>
                {state.data.items.filter((item) => !unreferencedOnly || !item.inUse).map((item) => (
                  <tr key={item.id}>
                    <td><a href={resolveAssetUrl(item.url)} target="_blank" rel="noopener noreferrer">{item.id}</a></td>
                    <td>{item.uploadedAt ? formatDateTime(item.uploadedAt) : '—'}</td>
                    <td>{t('{0} bytes', formatNumber(item.sizeBytes))}</td>
                    <td>{item.inUse ? t('Detected') : t('Not detected')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
