import { createHash, timingSafeEqual } from 'node:crypto';
import type { Order } from './domain/types';
import type { Storage } from './storage';

/** The order with this number, if the guest's secret tracking code belongs to it; null without saying what is wrong. */
export async function trackedOrder(db: Storage, number: string, token: string): Promise<Order | null> {
  const found = await db.orders.findByNumber(number);
  return validTrackingToken(found?.trackingTokenHash, token) ? found!.order : null;
}

export function validTrackingToken(hash: string | undefined, token: string): boolean {
  const supplied = createHash('sha256').update(token).digest();
  const known = hash !== undefined && /^[a-f0-9]{64}$/.test(hash);
  return timingSafeEqual(supplied, known ? Buffer.from(hash, 'hex') : Buffer.alloc(32)) && known;
}
