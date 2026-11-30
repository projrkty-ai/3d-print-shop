import { createHash, timingSafeEqual } from 'node:crypto';
import type { OrderDocument } from './db';

export function validTrackingToken(order: OrderDocument | null, token: string): boolean {
  const supplied = createHash('sha256').update(token).digest();
  const expected = order?.trackingTokenHash && /^[a-f0-9]{64}$/.test(order.trackingTokenHash)
    ? Buffer.from(order.trackingTokenHash, 'hex') : Buffer.alloc(32);
  return timingSafeEqual(supplied, expected) && Boolean(order?.trackingTokenHash);
}
