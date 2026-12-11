import { useState } from 'react';
import { api, ApiError } from '../../api/client';
import { LoadState } from '../../components/LoadState';
import { t } from '../../i18n';
import { useAdminAuth } from '../../store/AdminAuthContext';
import { useAdminData } from './useAdminData';

export function AdminReviewsPage() {
  const { state, reload } = useAdminData(() => api.listReviews(), []);
  const { signOut } = useAdminAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  async function moderate(id: string, status: 'approved' | 'rejected') {
    setBusy(id);
    setError('');
    try {
      await api.moderateReview(id, status);
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) signOut();
      setError(err instanceof ApiError ? err.message : t('Could not update review.'));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="admin">
      <h1>{t('Reviews')}</h1>
      <p className="muted">{t('Showing the 500 most recent reviews.')}</p>
      {error && <p className="banner banner--error" role="alert">{error}</p>}
      {state.status !== 'ready' ? <LoadState load={state} onRetry={reload} loadingText={t('Loading reviews…')} /> : (
        <ul>{state.data.map((review) => (
          <li className="card" key={review.id}>
            <p><strong>{review.author}</strong> · {review.rating}/5 · {review.productId}</p>
            <p>{review.text}</p>
            <p>{t('Status')}: {review.status === 'pending' ? t('Pending review') : review.status === 'approved' ? t('Approved') : t('Rejected by the shop')}</p>
            <button type="button" className="btn btn--ghost" disabled={busy !== null || review.status === 'approved'}
              onClick={() => void moderate(review.id, 'approved')}>{t('Approve')}</button>
            <button type="button" className="btn btn--ghost" disabled={busy !== null || review.status === 'rejected'}
              onClick={() => void moderate(review.id, 'rejected')}>{t('Reject')}</button>
          </li>
        ))}</ul>
      )}
    </div>
  );
}
