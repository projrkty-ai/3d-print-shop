import { createHash, randomBytes } from 'node:crypto';
import type { Customer, Order, OrderInput, OrderItem, PlacedOrder, PrintVariantSummary } from '../domain/types';
import { HttpError } from '../http';
import { t } from '../i18n';
import { workflowOf } from '../orderWorkflow';
import type { OrderSecrets, Storage } from '../storage';
import { canonicalJson } from '../../../shared/domain/utils/canonicalJson';

const POSTAL_CODES: Record<string, RegExp> = {
  PL: /^\d{2}-\d{3}$/, US: /^\d{5}(?:-\d{4})?$/, GB: /^[A-Z0-9]{2,4} ?[A-Z0-9]{3}$/,
  DE: /^\d{5}$/, FR: /^\d{5}$/, CZ: /^\d{3} ?\d{2}$/, SK: /^\d{3} ?\d{2}$/, AT: /^\d{4}$/,
};

/** Country codes and postal codes in capitals, phone numbers without separators; a postal code must fit a known country code. */
export function normalizeCustomer(customer: Customer): Customer {
  const rawCountry = customer.address.country.trim();
  const country = /^[A-Za-z]{2}$/.test(rawCountry) ? rawCountry.toUpperCase() : rawCountry;
  const postalCode = customer.address.postalCode.trim().toUpperCase().replace(/\s+/g, ' ');
  const pattern = Object.hasOwn(POSTAL_CODES, country) ? POSTAL_CODES[country] : undefined;
  if (pattern && !pattern.test(postalCode)) throw new HttpError(400, t('orderProblems'), [t('postalCountry')]);
  return {
    ...customer,
    ...(customer.phone !== undefined && { phone: customer.phone.replace(/[().\s-]/g, '').replace(/^00/, '+') }),
    address: { ...customer.address, country, postalCode },
  };
}

const customerVariant = ({ presets: _presets, support: _support, overrides: _overrides, ...variant }: PrintVariantSummary): PrintVariantSummary => variant;

/** Order lines as customers receive them: how the shop slices a catalog product's print variant stays private. */
export function customerItems<T extends OrderItem>(items: T[]): T[] {
  return items.map((item) => {
    const { model } = item;
    if (model.source !== 'catalog') return item;
    return { ...item, model: {
      ...model,
      ...(model.printVariant && { printVariant: customerVariant(model.printVariant) }),
      ...(model.plates && {
        plates: model.plates.map((plate) => plate.appearance?.printVariant
          ? { ...plate, appearance: { ...plate.appearance, printVariant: customerVariant(plate.appearance.printVariant) } }
          : plate),
      }),
    } };
  });
}

/** The records of an order nobody has worked on yet. */
export const newWorkflow = (order: Order) => ({ ...workflowOf({ ...order, workflow: undefined }), revision: 1, historyAvailable: true });

const sha256 = (value: string) => createHash('sha256').update(value);

export interface CheckoutIdentity {
  trackingToken: string;
  secrets: OrderSecrets;
}

/**
 * The customer's checkout key identifies retries and derives the tracking token: a repeated request can
 * be answered with the same token although only its hash is stored.
 */
export function checkoutIdentity(input: OrderInput): CheckoutIdentity {
  const { checkoutKey, pricingDigest: _digest, source, ...request } = input as OrderInput & { pricingDigest?: string };
  const trackingToken = checkoutKey ? sha256(`tracking:${checkoutKey}`).digest('base64url') : randomBytes(32).toString('base64url');
  return {
    trackingToken,
    secrets: {
      trackingTokenHash: sha256(trackingToken).digest('hex'),
      ...(checkoutKey && { checkout: {
        keyHash: sha256(`checkout:${checkoutKey}`).digest('hex'),
        requestHash: sha256(canonicalJson(source === undefined || source === 'catalog' ? request : { ...request, source })).digest('hex'),
      } }),
    },
  };
}

/**
 * The order an earlier attempt of this checkout placed, as that attempt would have reported it: the
 * shop may have worked on it since, and its notes, queue, measurements and inspections stay private.
 */
export async function placedOrder(db: Storage, { trackingToken, secrets: { checkout } }: CheckoutIdentity): Promise<PlacedOrder | null> {
  const found = checkout && await db.orders.findByCheckout(checkout.keyHash);
  if (!found) return null;
  const { printJob: _printJob, payment, ...order } = found.order;
  const quote = order.price.mode === 'quote';
  return {
    ...order,
    items: customerItems(quote ? order.items.map(({ review: _review, ...item }) => item) : order.items),
    price: quote ? { ...order.price, reviewed: null, total: null } : order.price,
    ...(payment && !quote && { payment }),
    adminNote: '',
    workflow: newWorkflow(found.order),
    trackingToken,
    ...(found.requestHash !== checkout.requestHash && { changesIgnored: true }),
  };
}
