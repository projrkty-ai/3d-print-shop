import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { t } from '../i18n';
import { Link } from 'react-router';
import { useCart } from '../store/CartContext';
import { useProducts } from '../store/ProductsContext';
import type { OrderStatus, TrackedOrder } from '../types';
import { formatPrice } from '../utils/pricing';
import { prepareReorder } from '../utils/reorder';
import { isTrackingUrl } from '../../../shared/domain/utils/trackingUrl';

const statusLabels: Record<OrderStatus, () => string> = {
  pending: () => t('Pending'),
  paid: () => t('Paid'),
  printing: () => t('Printing'),
  shipped: () => t('Shipped'),
  delivered: () => t('Delivered'),
  cancelled: () => t('Cancelled'),
};

export function TrackOrderPage() {
  const [number, setNumber] = useState('');
  const [token, setToken] = useState('');
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reordered, setReordered] = useState(false);
  const [comment, setComment] = useState('');
  const [defectLine, setDefectLine] = useState(0);
  const [defectUnit, setDefectUnit] = useState(1);
  const [defectEvidence, setDefectEvidence] = useState<string | undefined>();
  const [workflowMessage, setWorkflowMessage] = useState('');
  const { addItem } = useCart();
  const { products, load } = useProducts();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setOrder(null);
    setReordered(false);
    try {
      setOrder(await api.trackOrder(number.trim(), token.trim()));
    } catch (err) {
      setError(err instanceof ApiError && (err.status === 400 || err.status === 404)
        ? t('Order not found. Check the order number and tracking code.')
        : err instanceof ApiError ? err.message : t('Could not look up the order.'));
    } finally {
      setBusy(false);
    }
  }

  async function reorder() {
    setBusy(true);
    setError('');
    setReordered(false);
    try {
      const items = await api.reorderItems(number.trim(), token.trim());
      const prepared = prepareReorder(items, products);
      if (!prepared) {
        setError(t('Some items or options have changed or are unavailable. Please configure the products again.'));
        return;
      }

      prepared.forEach((item) => addItem(item));
      setReordered(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not prepare the reorder.'));
    } finally {
      setBusy(false);
    }
  }

  async function workflowAction(action: Record<string, unknown>) {
    if (!order?.workflow) return;
    setBusy(true); setError(''); setWorkflowMessage('');
    try {
      const workflow = await api.orderWorkflow(number.trim(), token.trim(), { ...action, revision: order.workflow.revision });
      setOrder({ ...order, workflow });
      setComment(''); setDefectEvidence(undefined);
      setWorkflowMessage('Your response has been recorded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record your response.');
      if (err instanceof ApiError && err.status === 409) {
        try { setOrder(await api.trackOrder(number.trim(), token.trim())); } catch { /* Keep the current view if reloading fails. */ }
      }
    } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <h1>{t('Track your order')}</h1>
      <form onSubmit={(event) => void submit(event)}>
        <label className="field"><span>{t('Order number')}</span>
          <input required disabled={busy} maxLength={100} value={number} onChange={(event) => { setNumber(event.target.value); setOrder(null); setReordered(false); }} />
        </label>
        <label className="field"><span>{t('Tracking code')}</span>
          <input required disabled={busy} maxLength={43} autoComplete="off" value={token} onChange={(event) => { setToken(event.target.value); setOrder(null); setReordered(false); }} />
        </label>
        <button className="btn btn--primary" disabled={busy}>{busy ? t('Loading…') : t('Find order')}</button>
      </form>
      {error && <p className="banner banner--error" role="alert">{error}</p>}
      {order && (
        <section aria-live="polite">
          <h2>{order.number}</h2>
          <p>{t('Status')}: {statusLabels[order.status]()}</p>
          {order.trackingUrl && isTrackingUrl(order.trackingUrl) && (
            <p><a href={order.trackingUrl} target="_blank" rel="noopener noreferrer">{t('Track shipment')}</a></p>
          )}
          <ul>{order.items.map((item, index) => <li key={index}>{item.quantity} × {item.productName}: {formatPrice(item.lineTotal)}</li>)}</ul>
          <p>{t('Total')}: {formatPrice(order.total)}</p>
          <p className="muted">{t('Payment is arranged separately and is not tracked online.')}</p>
          {order.workflow?.proof && <section>
            <h3>Review personalization proof — version {order.workflow.proof.version}</h3>
            <p>{order.workflow.proof.description}</p>
            {order.workflow.proof.image && <img src={order.workflow.proof.image} alt={`Personalization proof version ${order.workflow.proof.version}`} style={{ maxWidth: '100%' }} />}
            {order.workflow.proof.decision
              ? <p>Your decision for this exact version: {order.workflow.proof.decision.outcome} {order.workflow.proof.decision.comment}</p>
              : <>
                <p>Review the exact lettering and image arrangement. Approval applies only to this version; a replacement requires new approval. A correction request does not change the agreed items or price.</p>
                <label className="field"><span>Comment / requested correction</span><textarea disabled={busy} maxLength={5000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
                <button type="button" className="btn btn--primary" disabled={busy} onClick={() => {
                  if (window.confirm(`Approve personalization proof version ${order.workflow?.proof?.version}?`)) void workflowAction({ action: 'proof', version: order.workflow?.proof?.version, outcome: 'approved', comment });
                }}>Approve this proof version</button>
                <button type="button" className="btn btn--ghost" disabled={busy || !comment.trim()} onClick={() => void workflowAction({ action: 'proof', version: order.workflow?.proof?.version, outcome: 'correction', comment })}>Request correction</button>
              </>}
          </section>}
          {order.workflow?.proofRequired && !order.workflow.proof && <p>Production is waiting for the shop to prepare a personalization proof.</p>}
          {order.workflow?.deliveredAt && <section>
            <h3>Report a defect</h3>
            <p>Defect reports are accepted for {order.workflow.defectWindowDays} days after delivery, until {order.workflow.defectDeadline && new Date(order.workflow.defectDeadline).toLocaleString()}.</p>
            {order.status === 'delivered' && order.workflow.defectDeadline && Date.now() <= Date.parse(order.workflow.defectDeadline) ? <>
              <label className="field"><span>Item</span><select disabled={busy} value={defectLine} onChange={(e) => { setDefectLine(Number(e.target.value)); setDefectUnit(1); }}>{order.items.map((item, index) => <option key={index} value={index}>{item.productName}</option>)}</select></label>
              <label className="field"><span>Unit number</span><input disabled={busy} type="number" min={1} max={order.items[defectLine]?.quantity ?? 1} value={defectUnit} onChange={(e) => setDefectUnit(Number(e.target.value))} /></label>
              <label className="field"><span>Describe the defect</span><textarea disabled={busy} maxLength={5000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
              <label className="field"><span>Private evidence image (PNG, JPEG, WebP; up to 5 MB)</span><input disabled={busy} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
                const file = e.target.files?.[0]; setDefectEvidence(undefined);
                if (!file) return;
                if (file.size > 5_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setError('Choose an image under 5 MB.'); return; }
                const reader = new FileReader(); reader.onload = () => setDefectEvidence(String(reader.result)); reader.readAsDataURL(file);
              }} /></label>
              <button type="button" disabled={busy || !comment.trim()} className="btn btn--primary" onClick={() => void workflowAction({ action: 'defect', line: defectLine, unit: defectUnit, comment, evidence: defectEvidence })}>Submit private defect report</button>
            </> : <p>The reporting window is closed.</p>}
            <ul>{order.workflow.defects.map((d) => <li key={d.id}>{new Date(d.at).toLocaleString()}: item {d.line + 1}, unit {d.unit} — {d.comment}</li>)}</ul>
          </section>}
          {workflowMessage && <p role="status">{workflowMessage}</p>}
          <p className="muted">{t('Reorders use current prices. Check the cart before placing a new order.')}</p>
          <button type="button" className="btn btn--ghost" disabled={busy || load.status !== 'ready'} onClick={() => void reorder()}>{t('Add order to cart')}</button>
          {reordered && <p role="status">{t('Items added to cart.')} <Link to="/cart">{t('View cart →')}</Link></p>}
        </section>
      )}
    </div>
  );
}
