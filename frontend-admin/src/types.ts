import type { EmailTemplate, EmailTemplates, OrderStatus } from '../../shared/domain/types';

export * from '../../shared/domain/types';

/** GET /api/email-templates: one template per status (the same for every order), the defaults, and the variables. */
export interface EmailTemplatesResponse extends EmailTemplates {
  defaults: Record<OrderStatus, EmailTemplate>;
  definitions: Record<OrderStatus, { status: OrderStatus; label: string; variables: string[]; required: string[] }>;
}

/** The status email a status change would send; `missing` lists the `required` values without one. */
export interface StatusEmailPreview extends EmailTemplate {
  to: string;
  template: OrderStatus;
  required: string[];
  missing: string[];
}

/** How the server delivers customer emails. */
export interface MailDelivery {
  transport: 'smtp' | 'outbox' | 'disabled';
  from: string;
}
