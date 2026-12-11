import { useEffect, useRef, useState } from 'react';
import type { Customization, Product } from '../types';
import { parsePersonalizationCsv, PERSONALIZATION_MAX_BYTES, PERSONALIZATION_MAX_ROWS } from '../utils/personalizationCsv';
import { calculatePrice, formatPrice } from '../utils/pricing';
import { t } from '../i18n';

export function BatchPersonalization({ product, value, availableLines, blocked, onAdd }: {
  product: Product; value: Customization; availableLines: number; blocked: boolean;
  onAdd: (values: Customization[]) => void;
}) {
  const [csv, setCsv] = useState('');
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  let rows: ReturnType<typeof parsePersonalizationCsv> = [];
  let validation = '';
  if (csv) {
    try { rows = parsePersonalizationCsv(csv, product, value); } catch (err) { validation = (err as Error).message; }
  }
  if (!product.engraving.enabled) return null;
  const exceedsCart = rows.length > availableLines;
  return <fieldset className="option-group">
    <legend>{t("Batch personalization")}</legend>
    <p>{t("CSV header: text,colorId. One row per unit; colorId is optional. Maximum 50 rows and 64 KiB.")}</p>
    <input type="file" accept=".csv,text/csv" aria-label={t("Import personalization CSV")} onChange={async (event) => {
      const file = event.target.files?.[0];
      const id = ++request.current;
      event.target.value = '';
      if (!file) return;
      if (file.size > PERSONALIZATION_MAX_BYTES) { setError(t("CSV exceeds 64 KiB.")); return; }
      try {
        const text = await file.text();
        if (id === request.current) { setCsv(text); setError(''); }
      } catch { if (id === request.current) setError(t("Could not read CSV.")); }
    }} />
    <label>{t("Personalization CSV")}<textarea value={csv} maxLength={PERSONALIZATION_MAX_BYTES}
      onChange={(event) => { request.current++; setCsv(event.target.value); setError(''); }} /></label>
    {(error || validation) && <p role="alert">{error || validation}</p>}
    {rows.length > 0 && <table><thead><tr><th>{t("Row")}</th><th>{t("Text")}</th><th>{t("Color ID")}</th><th>{t("Price / validation")}</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.row}><td>{row.row}</td><td>{row.customization.engravingText}</td><td>{row.colorId || '—'}</td>
        <td>{row.errors.length ? row.errors.join(' ') : formatPrice(calculatePrice(product, row.customization).unitPrice)}</td></tr>)}</tbody></table>}
    {exceedsCart && <p role="alert">{t("The cart cannot exceed 50 order lines. Remove items or reduce this batch.")}</p>}
    <button type="button" className="btn btn--ghost" disabled={blocked || !!error || !!validation || exceedsCart || !rows.length || rows.length > PERSONALIZATION_MAX_ROWS || rows.some((row) => row.errors.length)}
      onClick={() => { onAdd(rows.map((row) => row.customization)); setCsv(''); }}>
      {t("Add personalized batch to cart")}
    </button>
  </fieldset>;
}
