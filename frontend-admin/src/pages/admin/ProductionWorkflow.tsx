import { t } from '../../i18n';
import { useRef, useState } from 'react';
import { api } from '../../api/client';
import type { Order } from '../../types';
import type { WorkflowActionInput } from '../../../../shared/domain/orderWorkflow';
import { formatDateTime, itemLabel, STATUS_LABELS } from './orderDisplay';

/**
 * Proofs, unit inspections, defects and remakes of an order, whatever its models' source, with its
 * status history. Manufacturing packages pin the files of catalog products, so only those orders have them.
 */
export function ProductionWorkflow({ order, onSaved }: { order: Order; onSaved: (order: Order) => void }) {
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
  const packages = order.source === 'catalog';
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
    {packages && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void packageDownload()}>{t('Download pinned manufacturing package')}</button>}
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
    <label className="field"><span>{t('Order line')}</span><select value={line} onChange={(e) => { setLine(Number(e.target.value)); setUnit(1); }}>{order.items.map((item, index) => <option key={index} value={index}>{index + 1}: {itemLabel(item.model, order)}</option>)}</select></label>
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
      {packages && <button type="button" disabled={busy} onClick={() => void packageDownload(r.id)}>{t('Download remake package')}</button>}
      {(r.status === 'pending' || r.status === 'failed') && <button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'printing', note: 'Remake production started' })}>{t('Start remake')}</button>}
      {r.status === 'printing' && <><button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'passed', note: evidence || 'Remake inspection passed' })}>{t('Inspection passed')}</button><button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'failed', note: evidence || 'Remake inspection failed' })}>{t('Inspection failed')}</button></>}
      {r.status === 'passed' && <button type="button" disabled={busy} onClick={() => void act({ action: 'remake-status', id: r.id, status: 'fulfilled', note: 'Remake fulfilled after inspection' })}>{t('Fulfill remake')}</button>}
      <ol>{r.history.map((h, i) => <li key={i}>{formatDateTime(h.at)}: {remakeLabels[h.status]} — {h.note}</li>)}</ol>
    </li>)}</ul>
  </section>;
}
