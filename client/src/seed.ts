/**
 * Seed content for the mock API. The markdown and screenshots are copied from samples/** into
 * client/src/seed-docs and client/src/seed-assets so the app never depends on those files at
 * runtime; image references use the real `/api/images/<id>` convention.
 */
import type { Annotation, Crop } from './types';

import ssoMarkdown from './seed-docs/sso-onboarding-guide.md?raw';
import webhookMarkdown from './seed-docs/webhook-delivery-runbook.md?raw';
import checkoutMarkdown from './seed-docs/checkout-visual-audit.md?raw';

import workspaceSecurityUrl from './seed-assets/workspace-security-settings.png?url';
import samlMappingUrl from './seed-assets/saml-attribute-mapping.png?url';
import roleMatrixUrl from './seed-assets/role-permissions-matrix.png?url';
import webhookArchUrl from './seed-assets/webhook-architecture-flow.png?url';
import deliveryLogsUrl from './seed-assets/delivery-logs-4k.png?url';
import retryPolicyUrl from './seed-assets/retry-policy-editor.png?url';
import incidentTimelineUrl from './seed-assets/incident-alert-timeline.jpg?url';
import checkoutTallUrl from './seed-assets/checkout-fullpage-tall.png?url';
import paymentStatesUrl from './seed-assets/payment-state-diagram.png?url';
import billingRecordUrl from './seed-assets/billing-redaction-screen.png?url';

export type SeedDoc = {
  id: string;
  title: string;
  markdown: string;
  createdAt: string;
  updatedAt: string;
};

export type SeedImage = {
  id: string;
  filename: string;
  mime: string;
  width: number;
  height: number;
  url: string;
  annotations: Annotation[];
  crop: Crop;
  createdAt: string;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The billing screenshot ships with a few annotations already applied so the document view shows
 * live blur redaction + a text note out of the box. Every one of them stays editable in the modal.
 */
const BILLING_ANNOTATIONS: Annotation[] = [
  { id: 'seed_blur_iban', type: 'blur', x: 548, y: 394, w: 448, h: 68, intensity: 14 },
  { id: 'seed_blur_pan', type: 'blur', x: 548, y: 640, w: 168, h: 68, intensity: 14 },
  { id: 'seed_blur_erp', type: 'blur', x: 548, y: 1002, w: 372, h: 68, intensity: 14 },
  {
    id: 'seed_note_redacted',
    type: 'text',
    x: 548,
    y: 1172,
    text: 'Redacted for external sharing — 3 sensitive fields blurred.',
    fontSize: 42,
    color: '#ef4444',
  },
];

export function buildSeedData(now: number = Date.now()): { docs: SeedDoc[]; images: SeedImage[] } {
  const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString();

  const images: SeedImage[] = [
    {
      id: 'img_ws_security',
      filename: 'workspace-security-settings.png',
      mime: 'image/png',
      width: 2560,
      height: 1560,
      url: workspaceSecurityUrl,
      annotations: [],
      crop: null,
      createdAt: iso(6 * DAY),
    },
    {
      id: 'img_saml_mapping',
      filename: 'saml-attribute-mapping.png',
      mime: 'image/png',
      width: 2560,
      height: 1640,
      url: samlMappingUrl,
      annotations: [],
      crop: null,
      createdAt: iso(6 * DAY),
    },
    {
      id: 'img_role_matrix',
      filename: 'role-permissions-matrix.png',
      mime: 'image/png',
      width: 2560,
      height: 1440,
      url: roleMatrixUrl,
      annotations: [],
      crop: null,
      createdAt: iso(6 * DAY),
    },
    {
      id: 'img_webhook_arch',
      filename: 'webhook-architecture-flow.png',
      mime: 'image/png',
      width: 2400,
      height: 1100,
      url: webhookArchUrl,
      annotations: [],
      crop: null,
      createdAt: iso(9 * DAY),
    },
    {
      id: 'img_delivery_logs',
      filename: 'delivery-logs-4k.png',
      mime: 'image/png',
      width: 3840,
      height: 2160,
      url: deliveryLogsUrl,
      annotations: [],
      crop: null,
      createdAt: iso(9 * DAY),
    },
    {
      id: 'img_retry_policy',
      filename: 'retry-policy-editor.png',
      mime: 'image/png',
      width: 2560,
      height: 1440,
      url: retryPolicyUrl,
      annotations: [],
      crop: null,
      createdAt: iso(9 * DAY),
    },
    {
      id: 'img_incident_timeline',
      filename: 'incident-alert-timeline.jpg',
      mime: 'image/jpeg',
      width: 2560,
      height: 1440,
      url: incidentTimelineUrl,
      annotations: [],
      crop: null,
      createdAt: iso(9 * DAY),
    },
    {
      id: 'img_checkout_tall',
      filename: 'checkout-fullpage-tall.png',
      mime: 'image/png',
      width: 1920,
      height: 3740,
      url: checkoutTallUrl,
      annotations: [],
      crop: null,
      createdAt: iso(4 * DAY),
    },
    {
      id: 'img_payment_states',
      filename: 'payment-state-diagram.png',
      mime: 'image/png',
      width: 1800,
      height: 906,
      url: paymentStatesUrl,
      annotations: [],
      crop: null,
      createdAt: iso(4 * DAY),
    },
    {
      id: 'img_billing_record',
      filename: 'billing-redaction-screen.png',
      mime: 'image/png',
      width: 2560,
      height: 1440,
      url: billingRecordUrl,
      annotations: BILLING_ANNOTATIONS,
      crop: null,
      createdAt: iso(4 * DAY),
    },
  ];

  // Ordered newest-updated first: the webhook runbook (longest, with tables + code) opens by default.
  const docs: SeedDoc[] = [
    {
      id: 'doc_webhook_runbook',
      title: 'Webhook Delivery Runbook',
      markdown: webhookMarkdown,
      createdAt: iso(9 * DAY),
      updatedAt: iso(4 * MINUTE),
    },
    {
      id: 'doc_sso_onboarding',
      title: 'SSO Onboarding Guide',
      markdown: ssoMarkdown,
      createdAt: iso(6 * DAY),
      updatedAt: iso(3 * HOUR),
    },
    {
      id: 'doc_checkout_audit',
      title: 'Checkout Visual Audit',
      markdown: checkoutMarkdown,
      createdAt: iso(4 * DAY),
      updatedAt: iso(DAY + 2 * HOUR),
    },
  ];

  return { docs, images };
}
