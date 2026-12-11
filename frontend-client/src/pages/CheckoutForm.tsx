import { t } from '../i18n';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import type { CartItem, Customer, PlacedOrder, PricingPreview } from '../types';
import { checkoutKey, finishCheckout } from '../store/checkoutKey';
import { formatPrice } from '../utils/pricing';
import { canonicalJson } from '../../../shared/domain/utils/canonicalJson';

/** The tracking code arrives only with this response, so closing the page before it would lose it. */
const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();

interface Props {
  items: CartItem[];
  onPlaced: (order: PlacedOrder) => void;
  onCancel: () => void;
}

const COUNTRIES = [
  ['PL', 'Poland'], ['DE', 'Germany'], ['GB', 'United Kingdom'], ['US', 'United States'],
  ['FR', 'France'], ['CZ', 'Czechia'], ['SK', 'Slovakia'], ['AT', 'Austria'],
] as const;

const emptyCustomer: Customer = {
  name: '',
  email: '',
  phone: '',
  address: { line1: '', line2: '', city: '', postalCode: '', country: '' },
};

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`field ${wide ? 'checkout__wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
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

  const setField = (field: 'name' | 'email' | 'phone', value: string) => { setReview(null); setCustomer((c) => ({ ...c, [field]: value })); };
  const setAddress = (field: keyof Customer['address'], value: string) =>
    { setReview(null); setCustomer((c) => ({ ...c, address: { ...c.address, [field]: value } })); };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setUncertain(false);
    let placing = false;
    const input = {
        customer: {
          ...customer,
          // Optional fields are left out rather than sent empty.
          phone: customer.phone?.trim() || undefined,
          address: { ...customer.address, line2: customer.address.line2?.trim() || undefined },
        },
        items: items.map(({ productId, customization, quantity, batchId }) => ({ productId, customization, quantity, ...(batchId && { batchId }) })),
        customerNote: note.trim() || undefined,
    };
    try {
      if (!review) {
        setReview(await api.previewOrder(input));
        setSubmitting(false);
        return;
      }
      window.addEventListener('beforeunload', warnBeforeLeaving);
      placing = true;
      const order = await api.createOrder({ ...input, pricingDigest: review.digest, checkoutKey: checkoutKey() });
      finishCheckout();
      onPlaced(order);
    } catch (err) {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      setUncertain(placing && (!(err instanceof ApiError) || err.status === 0 || err.status >= 500));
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
    } finally {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
    }
  }

  const { address } = customer;
  return (
    <form className="card checkout" onSubmit={(e) => void handleSubmit(e)}>
      <h2>{t("Checkout")}</h2>
      <div className="checkout__grid">
        <Field label={t("Full name")}>
          <input disabled={submitting} required value={customer.name} onChange={(e) => setField('name', e.target.value)} autoComplete="name" />
        </Field>
        <Field label={t("Email")}>
          <input disabled={submitting} required type="email" value={customer.email} onChange={(e) => setField('email', e.target.value)} autoComplete="email" />
        </Field>
        <Field label={t("Phone (optional)")}>
          <input disabled={submitting} type="tel" value={customer.phone} onChange={(e) => setField('phone', e.target.value)} autoComplete="tel" inputMode="tel" pattern="\+?[0-9 \(\)\-]{5,40}" />
        </Field>
        <Field label={t("Address")} wide>
          <input disabled={submitting} required value={address.line1} onChange={(e) => setAddress('line1', e.target.value)} autoComplete="address-line1" />
        </Field>
        <Field label={t("Apartment, suite, etc. (optional)")} wide>
          <input disabled={submitting} value={address.line2} onChange={(e) => setAddress('line2', e.target.value)} autoComplete="address-line2" />
        </Field>
        <Field label={t("City")}>
          <input disabled={submitting} required value={address.city} onChange={(e) => setAddress('city', e.target.value)} autoComplete="address-level2" />
        </Field>
        <Field label={t("Postal code")}>
          <input disabled={submitting} required value={address.postalCode} onChange={(e) => setAddress('postalCode', e.target.value)} autoComplete="postal-code" />
        </Field>
        <Field label={t("Country")}>
          <select disabled={submitting} required value={address.country} onChange={(e) => setAddress('country', e.target.value)} autoComplete="country">
            <option value="">{t("Select country")}</option>
            {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{t(name)}</option>)}
          </select>
        </Field>
        <Field label={t("Note for the workshop (optional)")} wide>
          <textarea disabled={submitting} rows={3} value={note} onChange={(e) => { setReview(null); setNote(e.target.value); }} maxLength={1000} />
        </Field>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          <strong>{error.message}</strong>
          {uncertain && <p>{t("Your order may already have been placed. Try again here: it won't be ordered twice, and you'll get your tracking code.")}</p>}
          {error.details.length > 0 && (
            <ul>
              {error.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {review && <section aria-label={t('Review authoritative prices')}>
        <h3>{t('Review authoritative prices')}</h3>
        {review.items.map((line, index) => <div key={index}>
          <strong>{line.productName}</strong> {line.quantity} x {formatPrice(line.unitPrice)}
          {items[index]?.unitPrice !== line.unitPrice && <p role="alert">
            {t('Price changed:')} {formatPrice(items[index]?.unitPrice ?? 0)} - {formatPrice(line.unitPrice)}
          </p>}
          {canonicalJson(items[index]?.customization) !== canonicalJson(line.customization) && <p role="alert">
            {t('Product choices changed. Return to the cart and review this configuration before ordering.')}
          </p>}
        </div>)}
        <p><strong>{t('Total:')} {formatPrice(review.total)}</strong></p>
        <p>{t('Confirm these server-validated prices. Any later change requires another review.')}</p>
      </section>}

      <p className="muted">{t("No payment is taken online — the shop will contact you to confirm the order and arrange payment.")}</p>
      <div className="checkout__actions">
        <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={submitting}>
          {t("Back")}
        </button>
        <button type="submit" className="btn btn--primary btn--large" disabled={submitting || !!review?.items.some((line, index) => canonicalJson(items[index]?.customization) !== canonicalJson(line.customization))}>
          {submitting ? t("Placing order…") : review ? t("Confirm and place order") : t("Review prices")}
        </button>
      </div>
    </form>
  );
}
