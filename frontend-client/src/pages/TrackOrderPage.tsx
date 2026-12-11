import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { LOCALE, t } from '../i18n';
import { Link } from 'react-router';
import { useCart } from '../store/CartContext';
import { useProducts } from '../store/ProductsContext';
import type { OrderStatus, TrackedOrder } from '../types';
import { formatPrice } from '../utils/pricing';
import { prepareReorder } from '../utils/reorder';
import { isTrackingUrl } from '../../../shared/domain/utils/trackingUrl';
import type { GuestActionInput } from '../../../shared/domain/orderWorkflow';

const statusLabels: Record<OrderStatus, () => string> = {
  received: () => t('Received'),
  quoted: () => t('Quote sent'),
  accepted: () => t('Accepted'),
  paid: () => t('Paid'),
  queued: () => t('Waiting to be printed'),
  printing: () => t('Printing'),
  done: () => t('Printed'),
  shipped: () => t('Shipped'),
  delivered: () => t('Delivered'),
  rejected: () => t('Rejected'),
  cancelled: () => t('Cancelled'),
};

export function TrackOrderPage() {
  const [number, setNumber] = useState('');
  const [token, setToken] = useState('');
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reordered, setReordered] = useState(false);
  const [proofComment, setProofComment] = useState('');
  const [defectComment, setDefectComment] = useState('');
  const [defectLine, setDefectLine] = useState(0);
  const [defectUnit, setDefectUnit] = useState(1);
  const [defectEvidence, setDefectEvidence] = useState<string | undefined>();
  const [evidenceInput, setEvidenceInput] = useState(0);
  const evidenceFile = useRef<File | undefined>(undefined);
  const [workflowMessage, setWorkflowMessage] = useState('');
  const { items: cartItems, addItems } = useCart();
  const { products, load } = useProducts();

  function resetDefectForm() {
    setDefectLine(0); setDefectUnit(1); setDefectComment(''); setDefectEvidence(undefined);
    evidenceFile.current = undefined;
    setEvidenceInput((key) => key + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setOrder(null);
    setReordered(false);
    setProofComment('');
    setWorkflowMessage('');
    resetDefectForm();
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
      if (cartItems.length + prepared.length > 50) {
        setError(t('The cart cannot exceed 50 order lines. Remove items or reduce this batch.'));
        return;
      }
      addItems(prepared);
      setReordered(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not prepare the reorder.'));
    } finally {
      setBusy(false);
    }
  }

  async function workflowAction(action: GuestActionInput) {
    if (!order?.workflow) return;
    setBusy(true); setError(''); setWorkflowMessage('');
    try {
      const workflow = await api.orderWorkflow(number.trim(), token.trim(), { ...action, revision: order.workflow.revision });
      setOrder({ ...order, workflow });
      if (action.action === 'proof') setProofComment('');
      else resetDefectForm();
      setWorkflowMessage(t('Your response has been recorded.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not record your response.'));
      if (err instanceof ApiError && err.status === 409) {
        try { setOrder(await api.trackOrder(number.trim(), token.trim())); } catch { /* Keep the current view if reloading fails. */ }
      }
    } finally { setBusy(false); }
  }

  const proof = order?.workflow?.proof;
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
          <ul>{order.items.map((item, index) => <li key={index}>{item.quantity} × {item.productName}{item.lineTotal !== null && `: ${formatPrice(item.lineTotal)}`}</li>)}</ul>
          {!!order.handlingFee && <p>{t('Handling fee per order')}: {formatPrice(order.handlingFee)}</p>}
          <p>{t('Total')}: {order.total !== null ? formatPrice(order.total)
            : order.status === 'rejected' || order.status === 'cancelled' ? t('No price was set') : t('Waiting for a quote')}</p>
          {order.total === null && order.status === 'received' && <p>{t('We are reviewing your models and will email you a price before anything is printed.')}</p>}
          <p className="muted">{t('Payment is arranged separately and is not tracked online.')}</p>
          {proof && <section>
            <h3>{t('Review personalization proof — version {value0}', { value0: proof.version })}</h3>
            <p>{proof.description}</p>
            {proof.image && <img src={proof.image} alt={t('Personalization proof version {value0}', { value0: proof.version })} style={{ maxWidth: '100%' }} />}
            {proof.decision
              ? <p>{t('Your decision for this exact version:')} {t(proof.decision.outcome)} {proof.decision.comment}</p>
              : <>
                <p>{t('Review the exact lettering and image arrangement. Approval applies only to this version; a replacement requires new approval. A correction request does not change the agreed items or price.')}</p>
                <label className="field"><span>{t('Comment / requested correction')}</span><textarea disabled={busy} maxLength={5000} value={proofComment} onChange={(e) => setProofComment(e.target.value)} /></label>
                <button type="button" className="btn btn--primary" disabled={busy} onClick={() => {
                  if (window.confirm(t('Approve personalization proof version {value0}?', { value0: proof.version }))) void workflowAction({ action: 'proof', version: proof.version, outcome: 'approved', comment: proofComment });
                }}>{t('Approve this proof version')}</button>
                <button type="button" className="btn btn--ghost" disabled={busy || !proofComment.trim()} onClick={() => void workflowAction({ action: 'proof', version: proof.version, outcome: 'correction', comment: proofComment })}>{t('Request correction')}</button>
              </>}
          </section>}
          {order.workflow?.proofRequired && !proof && <p>{t('Production is waiting for the shop to prepare a personalization proof.')}</p>}
          {order.workflow?.deliveredAt && <section>
            <h3>{t('Report a defect')}</h3>
            <p>{t('Defect reports are accepted for {value0} days after delivery, until {value1}.', {
              value0: order.workflow.defectWindowDays,
              value1: order.workflow.defectDeadline ? new Date(order.workflow.defectDeadline).toLocaleString(LOCALE) : '—',
            })}</p>
            {order.status === 'delivered' && order.workflow.defectDeadline && Date.now() <= Date.parse(order.workflow.defectDeadline) ? <>
              <label className="field"><span>{t('Item')}</span><select disabled={busy} value={defectLine} onChange={(e) => { setDefectLine(Number(e.target.value)); setDefectUnit(1); }}>{order.items.map((item, index) => <option key={index} value={index}>{item.productName}</option>)}</select></label>
              <label className="field"><span>{t('Unit number')}</span><input disabled={busy} type="number" min={1} max={order.items[defectLine]?.quantity ?? 1} value={defectUnit} onChange={(e) => setDefectUnit(Number(e.target.value))} /></label>
              <label className="field"><span>{t('Describe the defect')}</span><textarea disabled={busy} maxLength={5000} value={defectComment} onChange={(e) => setDefectComment(e.target.value)} /></label>
              <label className="field"><span>{t('Private evidence image (PNG, JPEG, WebP; up to 5 MB)')}</span><input key={evidenceInput} disabled={busy} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
                const file = e.target.files?.[0]; setDefectEvidence(undefined); evidenceFile.current = file;
                if (!file) return;
                if (file.size > 5_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setError(t('Choose an image under 5 MB.')); return; }
                const reader = new FileReader(); reader.onload = () => { if (evidenceFile.current === file) setDefectEvidence(String(reader.result)); }; reader.readAsDataURL(file);
              }} /></label>
              <button type="button" disabled={busy || !defectComment.trim()} className="btn btn--primary" onClick={() => void workflowAction({ action: 'defect', line: defectLine, unit: defectUnit, comment: defectComment, evidence: defectEvidence })}>{t('Submit private defect report')}</button>
            </> : <p>{t('The reporting window is closed.')}</p>}
            <ul>{order.workflow.defects.map((d) => <li key={d.id}>{t('{value0}: item {value1}, unit {value2}', {
              value0: new Date(d.at).toLocaleString(LOCALE), value1: d.line + 1, value2: d.unit,
            })} — {d.comment}</li>)}</ul>
          </section>}
          {workflowMessage && <p role="status">{workflowMessage}</p>}
          {order.source === 'catalog' && <>
            <p className="muted">{t('Reorders use current prices. Check the cart before placing a new order.')}</p>
            <button type="button" className="btn btn--ghost" disabled={busy || load.status !== 'ready'} onClick={() => void reorder()}>{t('Add order to cart')}</button>
            {reordered && <p role="status">{t('Items added to cart.')} <Link to="/cart">{t('View cart →')}</Link></p>}
          </>}
        </section>
      )}
    </div>
  );
}
