import { t } from '../i18n';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { CustomerFields, customerForSubmission, emptyCustomer, ErrorBanner, Field } from '../components/CustomerFields';
import type { CartItem, CatalogModel, CatalogOrderInput, Customer, OrderItem, PlacedOrder, PricingPreview } from '../types';
import { mayBePlaced, placeOrder } from '../store/checkoutKey';
import { formatPrice } from '../utils/pricing';
import { canonicalJson } from '../../../shared/domain/utils/canonicalJson';

interface Props {
  items: CartItem[];
  onPlaced: (order: PlacedOrder) => void;
  onCancel: () => void;
}

/** Collects contact and shipping details and places the order; prices are set by the server. */
export function CheckoutForm({ items, onPlaced, onCancel }: Props) {
  const [customer, setCustomer] = useState<Customer>(emptyCustomer);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  /** The order may have been placed although its confirmation never arrived. */
  const [uncertain, setUncertain] = useState(false);
  const [review, setReview] = useState<PricingPreview | null>(null);
  useEffect(() => { setReview(null); }, [items]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setUncertain(false);
    let placing = false;
    const input: CatalogOrderInput = {
      customer: customerForSubmission(customer),
      items: items.map(({ productId, customization, quantity, batchId }) => ({ productId, customization, quantity, ...(batchId && { batchId }) })),
      customerNote: note.trim() || undefined,
    };
    try {
      if (!review) {
        setReview(await api.previewOrder(input));
        setSubmitting(false);
        return;
      }
      placing = true;
      onPlaced(await placeOrder('', (checkoutKey) => api.createOrder({ ...input, pricingDigest: review.digest, checkoutKey })));
    } catch (err) {
      setUncertain(placing && mayBePlaced(err));
      if (err instanceof ApiError && err.status === 409) {
        setReview(null);
        try { setReview(await api.previewOrder(input)); }
        catch (previewError) {
          setError(previewError instanceof ApiError ? previewError : new ApiError(0, t("Could not place the order.")));
          setSubmitting(false);
          return;
        }
      }
      setError(err instanceof ApiError ? err : new ApiError(0, t("Could not place the order.")));
      setSubmitting(false);
    }
  }

  const lines = review?.items ?? [];
  const choicesChanged = (line: OrderItem<CatalogModel>, index: number) =>
    canonicalJson(items[index]?.customization) !== canonicalJson(line.model.customization);
  return (
    <form className="card checkout" onSubmit={(e) => void handleSubmit(e)}>
      <h2>{t("Checkout")}</h2>
      <div className="checkout__grid">
        <CustomerFields customer={customer} disabled={submitting} countryList
          onChange={(update) => { setReview(null); setCustomer(update); }} />
        <Field label={t("Note for the workshop (optional)")} wide>
          <textarea disabled={submitting} rows={3} value={note} onChange={(e) => { setReview(null); setNote(e.target.value); }} maxLength={1000} />
        </Field>
      </div>

      {error && <ErrorBanner message={error.message} details={error.details} uncertain={uncertain} />}
      {review && <section aria-label={t('Review authoritative prices')}>
        <h3>{t('Review authoritative prices')}</h3>
        {lines.map((line, index) => <div key={index}>
          <strong>{line.model.productName}</strong> {line.quantity} x {formatPrice(line.unitPrice ?? 0)}
          {items[index]?.unitPrice !== line.unitPrice && <p role="alert">
            {t('Price changed:')} {formatPrice(items[index]?.unitPrice ?? 0)} - {formatPrice(line.unitPrice ?? 0)}
          </p>}
          {choicesChanged(line, index) && <p role="alert">
            {t('Product choices changed. Return to the cart and review this configuration before ordering.')}
          </p>}
        </div>)}
        {!!review.handlingFee && <p>{t('Handling fee per order')}: {formatPrice(review.handlingFee)}</p>}
        <p><strong>{t('Total:')} {formatPrice(review.total)}</strong></p>
        <p>{t('Confirm these server-validated prices. Any later change requires another review.')}</p>
      </section>}

      <p className="muted">{t("No payment is taken online — the shop will contact you to confirm the order and arrange payment.")}</p>
      <div className="checkout__actions">
        <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={submitting}>
          {t("Back")}
        </button>
        <button type="submit" className="btn btn--primary btn--large" disabled={submitting || lines.some(choicesChanged)}>
          {submitting ? t("Placing order…") : review ? t("Confirm and place order") : t("Review prices")}
        </button>
      </div>
    </form>
  );
}
