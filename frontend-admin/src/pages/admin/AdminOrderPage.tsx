import { t } from '../../i18n';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api/client';
import { ConfigurationDetails, ItemSwatch } from '../../components/ConfiguredItem';
import { LoadState } from '../../components/LoadState';
import { ORDER_STATUSES, type Order, type OrderStatus } from '../../types';
import { configuredItemSurfaces } from '../../utils/customization';
import { formatPrice } from '../../utils/pricing';
import { formatDateTime, OrderStatusBadge, STATUS_LABELS } from './orderDisplay';
import { useAdminData } from './useAdminData';
import { ORDER_TRANSITIONS, type WorkflowActionInput } from '../../../../shared/domain/orderWorkflow';

export function AdminOrderPage() {
  const { orderId = '' } = useParams();
  const { state, setData, reload } = useAdminData(() => api.getOrder(orderId), [orderId]);

  if (state.status !== 'ready') {
    return (
      <div className="admin">
        <Link to="/admin/orders" className="muted">{t("← All orders")}</Link>
        <LoadState load={state} onRetry={reload} loadingText={t("Loading order…")} />
      </div>
    );
  }
  // Keyed by id only: after a save the form already matches the server, and remounting would drop the success message.
  return <OrderDetails key={state.data.id} order={state.data} onSaved={setData} />;
}

function OrderDetails({ order, onSaved }: { order: Order; onSaved: (order: Order) => void }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<OrderStatus>(order.status);
  const [adminNote, setAdminNote] = useState(order.adminNote);
  const [trackingUrl, setTrackingUrl] = useState(order.trackingUrl ?? '');
  const [correction, setCorrection] = useState(false);
  const [transitionNote, setTransitionNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const dirty = status !== order.status || adminNote !== order.adminNote || trackingUrl !== (order.trackingUrl ?? '');
  const { customer } = order;

  /** Workflow responses carry the newest order: unedited fields follow it, so saving can't undo another admin's change. */
  function adoptWorkflow(updated: Order) {
    if (status === order.status) setStatus(updated.status);
    if (adminNote === order.adminNote) setAdminNote(updated.adminNote);
    if (trackingUrl === (order.trackingUrl ?? '')) setTrackingUrl(updated.trackingUrl ?? '');
    onSaved(updated);
  }

  async function save() {
    if (status !== order.status && !window.confirm(t(
      "Confirm status transition from {0} to {1}. {2} Paid is a manual operational status, not a payment confirmation.",
      STATUS_LABELS[order.status], STATUS_LABELS[status], correction ? t("This is an explicit correction.") : '',
    ))) return;
    setBusy(true);
    setMessage(null);
    try {
      const updated = await api.updateOrder(order.id, {
        status, adminNote, revision: order.workflow?.revision ?? 0, correction, note: transitionNote,
        ...(trackingUrl !== (order.trackingUrl ?? '') && { trackingUrl }),
      });
      onSaved(updated);
      setAdminNote(updated.adminNote);
      setTrackingUrl(updated.trackingUrl ?? '');
      setStatus(updated.status);
      setCorrection(false);
      setTransitionNote('');
      setMessage({ kind: 'success', text: t("Order updated.") });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : t("Could not update the order.") });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(t("Delete order {0}? This cannot be undone.", order.number))) return;
    setBusy(true);
    try {
      await api.deleteOrder(order.id);
      navigate('/admin/orders', { state: { message: t("Deleted order {0}.", order.number) } });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : t("Could not delete the order.") });
      setBusy(false);
    }
  }

  return (
    <div className="admin order-detail">
      <div className="admin__header">
        <div>
          <Link to="/admin/orders" className="muted">{t("← All orders")}</Link>
          <h1>{t("Order")} <span className="mono">{order.number}</span> <OrderStatusBadge status={order.status} />
          </h1>
          <p className="muted">{t("Placed")} {formatDateTime(order.createdAt)}
            {order.updatedAt !== order.createdAt && t(" · updated {0}", formatDateTime(order.updatedAt))}
          </p>
        </div>
        <div className="admin__header-actions">
          <button type="button" className="btn btn--ghost btn--danger" onClick={() => void remove()} disabled={busy}>{t("Delete order")}</button>
        </div>
      </div>

      {message && (
        <p className={`banner banner--${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      <div className="order-detail__layout">
        <section className="card">
          <h2>{t("Items")}</h2>
          <ul className="order-items">
            {order.items.map((item, i) => (
              <li key={i} className="order-item">
                <ItemSwatch item={item} />
                <div className="order-item__info">
                  <Link to={`/product/${item.productId}`} className="cart-item__name">
                    {item.productName}
                  </Link>
                  <ConfigurationDetails item={item} />
                  {configuredItemSurfaces(item).map(({ plate, textureDataUrl }) => textureDataUrl ? (
                    <figure key={plate?.id ?? 'root'} className="order-item__texture">
                      <img
                        src={textureDataUrl}
                        alt={plate
                          ? t("Texture uploaded for {0}, {1}", item.productName, plate.name)
                          : t("Texture uploaded for {0}", item.productName)}
                      />
                      <figcaption className="muted">
                        {plate ? `${plate.name} ${t("— customer's texture picture")}` : t("Customer's texture picture")}
                      </figcaption>
                    </figure>
                  ) : null)}
                  <details className="order-item__prices">
                    <summary>{t("Price breakdown")}</summary>
                    <table className="summary__lines">
                      <tbody>
                        {item.priceLines.map((line) => (
                          <tr key={line.label}>
                            <td>
                              {line.label}
                              {line.note && <small className="summary__note">{line.note}</small>}
                            </td>
                            <td>{formatPrice(line.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </div>
                <div className="order-item__total">
                  {item.quantity} × {formatPrice(item.unitPrice)}
                  <strong>{formatPrice(item.lineTotal)}</strong>
                </div>
              </li>
            ))}
          </ul>
          <div className="order-detail__total">{t("Total")} <strong>{formatPrice(order.total)}</strong>
          </div>
        </section>

        <aside>
          <section className="card">
            <h2>{t("Payment")}</h2>
            <p>{order.payment
              ? t("Online payment is unavailable. Offline payment is not tracked here.")
              : t("Payment information is unavailable for this older order.")}</p>
          </section>
          <section className="card">
            <h2>{t("Customer")}</h2>
            <p className="order-detail__customer">
              <strong>{customer.name}</strong>
              <br />
              <a href={`mailto:${customer.email}`}>{customer.email}</a>
              {customer.phone && (
                <>
                  <br />
                  {customer.phone}
                </>
              )}
            </p>
            <h3>{t("Ship to")}</h3>
            <address>
              {customer.address.line1}
              {customer.address.line2 && (
                <>
                  <br />
                  {customer.address.line2}
                </>
              )}
              <br />
              {customer.address.postalCode} {customer.address.city}
              <br />
              {customer.address.country}
            </address>
            {order.customerNote && (
              <>
                <h3>{t("Customer note")}</h3>
                <p className="order-detail__note">{order.customerNote}</p>
              </>
            )}
          </section>

          <section className="card">
            <h2>{t("Fulfilment")}</h2>
            <label className="field">
              <span>{t("Status")}</span>
              <select disabled={busy} value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}>
                {(correction ? ORDER_STATUSES : [order.status, ...ORDER_TRANSITIONS[order.status]]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <label><input type="checkbox" checked={correction} disabled={busy} onChange={(e) => { setCorrection(e.target.checked); setStatus(order.status); }} /> {t("Explicit status correction (reason required)")}</label>
            <label className="field"><span>{t("Transition / correction reason")}</span><textarea disabled={busy} value={transitionNote} onChange={(e) => setTransitionNote(e.target.value)} maxLength={5000} /></label>
            <p className="muted">{t("Paid is recorded manually. Printing requires current proof approval when enabled; fulfillment requires inspection clearance.")}</p>
            <label className="field">
              <span>{t("Shipment tracking URL (optional)")}</span>
              <input disabled={busy} type="url" maxLength={2000} value={trackingUrl} onChange={(e) => setTrackingUrl(e.target.value)}
                placeholder="https://" />
              <small>{t("Customers with the order tracking code can see this link. Use HTTPS.")}</small>
            </label>
            <label className="field">
              <span>{t("Internal note")}</span>
              <textarea
                name="adminNote"
                disabled={busy}
                rows={4}
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
                placeholder={t("Tracking number, print notes… (not shown to the customer)")}
                maxLength={5000}
              />
            </label>
            <button type="button" className="btn btn--primary" onClick={() => void save()} disabled={!dirty || busy}>
              {busy ? t("Saving…") : t("Save changes")}
            </button>
          </section>
        </aside>
      </div>
      <ProductionWorkflow order={order} onSaved={adoptWorkflow} />
    </div>
  );
}

function ProductionWorkflow({ order, onSaved }: { order: Order; onSaved: (order: Order) => void }) {
  const w = order.workflow;
  const checklist = w?.checklist ?? ['Dimensions', 'Appearance', 'Structural integrity'];
  const [proofRequired, setProofRequired] = useState(w?.proofRequired ?? false);
  const [inspectionRequired, setInspectionRequired] = useState(w?.inspectionRequired ?? false);
  const [checklistText, setChecklistText] = useState(checklist.join('\n'));
  const [days, setDays] = useState(w?.defectWindowDays ?? 30);
  const [description, setDescription] = useState('');
  const [proofImage, setProofImage] = useState<string | undefined>();
  const [proofInput, setProofInput] = useState(0);
  const proofFile = useRef<File | undefined>(undefined);
  const [line, setLine] = useState(0);
  const [unit, setUnit] = useState(1);
  const [failed, setFailed] = useState<string[]>([]);
  const [evidence, setEvidence] = useState('');
  const [origin, setOrigin] = useState('');
  const [reason, setReason] = useState('');
  const [corrected, setCorrected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const currentProof = w?.proofs.at(-1);
  const remakeLabels = { pending: t('Pending'), printing: t('Printing'), passed: t('Passed'), failed: t('Failed'), fulfilled: t('Fulfilled') };
  async function act(action: WorkflowActionInput) {
    setBusy(true); setMessage('');
    try {
      onSaved(await api.orderWorkflow(order.id, { ...action, revision: w?.revision ?? 0 }));
      // Entries belong to the saved record; leaving them would attach them to the next unit, proof or remake.
      if (action.action === 'proof') {
        setDescription(''); setProofImage(undefined);
        proofFile.current = undefined;
        setProofInput((key) => key + 1);
      } else if (action.action === 'inspection') { setFailed([]); setEvidence(''); }
      else if (action.action === 'remake') { setOrigin(''); setReason(''); setCorrected(false); }
      else if (action.action === 'remake-status' && (action.status === 'passed' || action.status === 'failed')) setEvidence('');
      setMessage(t('Workflow saved.'));
    } catch (error) { setMessage(error instanceof Error ? error.message : t('Could not save workflow.')); }
    finally { setBusy(false); }
  }
  async function packageDownload(remakeId?: string) {
    setBusy(true); setMessage('');
    try {
      const pkg = await api.manufacturingPackage(order.id, remakeId);
      const url = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = `manufacturing-${order.number}${remakeId ? `-${remakeId}` : ''}.json`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setMessage(error instanceof Error ? error.message : t('Package unavailable.')); }
    finally { setBusy(false); }
  }
  async function reloadWorkflow() {
    setBusy(true);
    try {
      const updated = await api.getOrder(order.id);
      onSaved(updated);
      setProofRequired(updated.workflow?.proofRequired ?? false);
      setInspectionRequired(updated.workflow?.inspectionRequired ?? false);
      setChecklistText((updated.workflow?.checklist ?? ['Dimensions', 'Appearance', 'Structural integrity']).join('\n'));
      setDays(updated.workflow?.defectWindowDays ?? 30);
      setFailed([]);
      setMessage(t('Latest order loaded; review before retrying.'));
    }
    catch (error) { setMessage(error instanceof Error ? error.message : t('Reload failed.')); }
    finally { setBusy(false); }
  }
  return <section className="card">
    <h2>{t('Production workflow')}</h2>
    {message && <p role="status">{message}</p>}
    <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void reloadWorkflow()}>{t('Reload latest workflow')}</button>
    <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void packageDownload()}>{t('Download pinned manufacturing package')}</button>
    <h3>{t('Transition history')}</h3>
    {!w?.historyAvailable && <p>{t('Earlier transition history is unavailable for this historical order.')}</p>}
    <ol>{w?.history.map((event, i) => <li key={i}>{formatDateTime(event.at)}: {STATUS_LABELS[event.from]} → {STATUS_LABELS[event.to]} {event.correction && t('(explicit correction)')} {event.note}</li>)}</ol>
    <details><summary>{t('Shop review, inspection and defect policy')}</summary>
      <label><input type="checkbox" checked={proofRequired} onChange={(e) => setProofRequired(e.target.checked)} /> {t('Require guest proof approval')}</label>
      <label><input type="checkbox" checked={inspectionRequired} onChange={(e) => setInspectionRequired(e.target.checked)} /> {t('Require every unit to pass inspection')}</label>
      <label className="field"><span>{t('Inspection checklist (one check per line)')}</span><textarea value={checklistText} maxLength={6000} onChange={(e) => setChecklistText(e.target.value)} /></label>
      <label className="field"><span>{t('Defect window after delivery (days)')}</span><input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
      <button type="button" disabled={busy} onClick={() => void act({ action: 'policy', proofRequired, inspectionRequired, checklist: checklistText.split('\n').map((v) => v.trim()).filter(Boolean), defectWindowDays: days })}>{t('Save policy before production')}</button>
    </details>
    <h3>{t('Personalization proof')}</h3>
    {currentProof && <div><p>{t('Version {0}: {1}', currentProof.version, currentProof.description)}</p>{currentProof.image && <img src={currentProof.image} alt={t('Personalization proof {0}', currentProof.version)} style={{ maxWidth: '100%' }} />}<p>{currentProof.decision ? <>{currentProof.decision.outcome === 'approved' ? t('Approved') : t('Correction requested')}: {currentProof.decision.comment ?? ''}</> : t('Awaiting verified guest decision')}</p></div>}
    <label className="field"><span>{t('Exact lettering / arrangement and instructions')}</span><textarea value={description} maxLength={5000} onChange={(e) => setDescription(e.target.value)} /></label>
    <label className="field"><span>{t('Private proof image (PNG, JPEG or WebP; up to 5 MB)')}</span><input key={proofInput} disabled={busy} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
      const file = e.target.files?.[0]; setProofImage(undefined); proofFile.current = file;
      if (!file) return;
      if (file.size > 5_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setMessage(t('Choose a PNG, JPEG or WebP under 5 MB.')); return; }
      const reader = new FileReader(); reader.onload = () => { if (proofFile.current === file) setProofImage(String(reader.result)); }; reader.readAsDataURL(file);
    }} /></label>
    <button type="button" disabled={busy || !description.trim()} onClick={() => void act({ action: 'proof', description, image: proofImage })}>{t('Publish new proof version (invalidates approval)')}</button>
    <p className="muted">{t('Proof corrections never change the original items or agreed price. Commercial specification changes require separate agreement.')}</p>
    <h3>{t('Private unit inspection')}</h3>
    <label className="field"><span>{t('Order line')}</span><select value={line} onChange={(e) => { setLine(Number(e.target.value)); setUnit(1); }}>{order.items.map((item, index) => <option key={index} value={index}>{index + 1}: {item.productName}</option>)}</select></label>
    <label className="field"><span>{t('Unit')}</span><input type="number" min={1} max={order.items[line]?.quantity ?? 1} value={unit} onChange={(e) => setUnit(Number(e.target.value))} /></label>
    {checklist.map((label) => <label key={label}><input type="checkbox" checked={!failed.includes(label)} onChange={(e) => setFailed((old) => e.target.checked ? old.filter((v) => v !== label) : [...old, label])} /> {label}</label>)}
    <label className="field"><span>{t('Internal evidence / observation (private)')}</span><textarea value={evidence} maxLength={5000} onChange={(e) => setEvidence(e.target.value)} /></label>
    <button type="button" disabled={busy} onClick={() => void act({ action: 'inspection', line, unit, checks: checklist.map((label) => ({ label, passed: !failed.includes(label) })), outcome: failed.some((label) => checklist.includes(label)) ? 'fail' : 'pass', evidence })}>{t('Record inspection')}</button>
    <ul>{w?.inspections.map((i) => <li key={i.id}>{t('Line {0}, unit {1}: {2}', i.line + 1, i.unit, i.outcome === 'pass' ? t('Pass') : t('Fail'))} — {formatDateTime(i.at)} — {i.evidence}</li>)}</ul>
    <h3>{t('Defects and linked remake jobs')}</h3>
    <ul>{w?.defects.map((d) => <li key={d.id}>{t('Line {0}, unit {1}: {2}', d.line + 1, d.unit, d.comment)} {d.evidence && <img src={d.evidence} alt={t('Private defect evidence')} style={{ maxWidth: '100%' }} />}</li>)}</ul>
    <label className="field"><span>{t('Link a defect or failed inspection')}</span><select value={origin} onChange={(e) => setOrigin(e.target.value)}><option value="">{t('Select a case')}</option>{w?.defects.map((d) => <option key={d.id} value={`defect:${d.id}`}>{t('Defect: line {0}, unit {1}', d.line + 1, d.unit)}</option>)}{w?.inspections.filter((i) => i.outcome === 'fail').map((i) => <option key={i.id} value={`inspection:${i.id}`}>{t('Failed inspection: line {0}, unit {1}', i.line + 1, i.unit)}</option>)}</select></label>
    <label className="field"><span>{t('Remake explanation')}</span><textarea value={reason} maxLength={5000} onChange={(e) => setReason(e.target.value)} /></label>
    <label><input type="checkbox" checked={corrected} onChange={(e) => setCorrected(e.target.checked)} /> {t('Use explicitly approved correction (current approved proof)')}</label>
    <button type="button" disabled={busy || !origin || !reason.trim() || (corrected && currentProof?.decision?.outcome !== 'approved')} onClick={() => void act({ action: 'remake', reason, specification: corrected ? 'approved-correction' : 'original', ...(corrected && { proofVersion: currentProof?.version }), ...(origin.startsWith('defect:') ? { defectId: origin.split(':')[1] } : { inspectionId: origin.split(':')[1] }) })}>{t('Create separate remake job')}</button>
    <ul>{w?.remakes.map((r) => <li key={r.id}><strong>{r.id}</strong>: {r.reason} — {r.specification === 'original' ? t('Original specification') : t('Approved correction')} {r.proofVersion && `(${t('Proof {0}', r.proofVersion)})`} — {remakeLabels[r.status]}
      <button type="button" disabled={busy} onClick={() => void packageDownload(r.id)}>{t('Download remake package')}</button>
      {(r.status === 'pending' || r.status === 'failed') && <button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'printing', note: 'Remake production started' })}>{t('Start remake')}</button>}
      {r.status === 'printing' && <><button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'passed', note: evidence || 'Remake inspection passed' })}>{t('Inspection passed')}</button><button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'failed', note: evidence || 'Remake inspection failed' })}>{t('Inspection failed')}</button></>}
      {r.status === 'passed' && <button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'fulfilled', note: 'Remake fulfilled after inspection' })}>{t('Fulfill remake')}</button>}
      <ol>{r.history.map((h, i) => <li key={i}>{formatDateTime(h.at)}: {remakeLabels[h.status]} — {h.note}</li>)}</ol>
    </li>)}</ul>
  </section>;
}
