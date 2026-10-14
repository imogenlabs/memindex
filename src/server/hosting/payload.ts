// SPDX-License-Identifier: Apache-2.0
//
// The slice of LemonSqueezy's webhook JSON this feature reads. Shape from
// LemonSqueezy's webhook docs: { meta: { event_name, test_mode, ... },
// data: { type, id, attributes } }. Everything else is ignored.

import { z } from 'zod';

const idString = z.union([z.string(), z.number()]).transform(v => String(v));
const nullableDate = z.string().nullish();

export const LemonWebhookSchema = z.object({
  meta: z.object({
    event_name: z.string().min(1),
    test_mode: z.boolean().optional(),
  }),
  data: z.object({
    type: z.string(),
    id: idString,
    attributes: z.object({
      user_email: z.string().nullish(),
      status: z.string().nullish(),
      test_mode: z.boolean().optional(),
      order_id: idString.nullish(),
      variant_id: idString.nullish(),
      first_order_item: z.object({ variant_id: idString.nullish() }).partial().nullish(),
      ends_at: nullableDate,
      updated_at: nullableDate,
    }).passthrough(),
  }),
});

export type LemonWebhook = z.infer<typeof LemonWebhookSchema>;

/** Variant id of what was bought: orders carry it on the first item, subscriptions directly. */
export function variantIdOf(payload: LemonWebhook): string | null {
  const a = payload.data.attributes;
  return a.variant_id ?? a.first_order_item?.variant_id ?? null;
}

/** The order a subscription event belongs to: orders are their own id. */
export function orderIdOf(payload: LemonWebhook): string {
  return payload.data.type === 'orders' ? payload.data.id : (payload.data.attributes.order_id ?? '');
}

export function isTestMode(payload: LemonWebhook): boolean {
  return payload.meta.test_mode ?? payload.data.attributes.test_mode ?? false;
}

/**
 * One id per thing that happened, stable across LemonSqueezy's redeliveries
 * (which get a new webhook id, so that one is no use). A subscription event
 * includes updated_at because the same subscription can be cancelled, resumed
 * and cancelled again, and each of those is its own delivery.
 */
export function deliveryIdOf(payload: LemonWebhook): string {
  const event = payload.meta.event_name;
  if (payload.data.type === 'subscriptions') {
    return `${event}:${payload.data.id}:${payload.data.attributes.updated_at ?? ''}`;
  }
  return `${event}:${payload.data.id}`;
}
