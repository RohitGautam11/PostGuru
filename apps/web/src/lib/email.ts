import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { C } from './design';

export type CampaignStatus = 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED' | 'FAILED';
export type RecipientStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'DELIVERED' | 'BOUNCED' | 'FAILED' | 'SKIPPED' | 'CANCELLED';

export interface EmailStatus {
  configured: boolean;
  provider: string | null;
  from: string;
  dailyLimit: number;
  sentToday: number;
  ratePerMinute: number;
  deliveryTracking: boolean;
  companyAddressSet: boolean;
  maxRecipients: number;
}
export interface CampaignStats {
  total: number;
  queued: number;
  sending: number;
  sent: number;
  delivered: number;
  bounced: number;
  failed: number;
  skipped: number;
  cancelled: number;
}
export interface Campaign {
  id: string;
  name: string;
  subject: string;
  body: string;
  fromName: string | null;
  replyTo: string | null;
  useRowContent: boolean;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  stats: CampaignStats;
}
export interface CampaignDetail extends Campaign {
  events: { id: string; type: string; detail: string | null; createdAt: string; recipient: { email: string } | null }[];
  variables: string[];
}
export interface Recipient {
  id: string;
  email: string;
  name: string | null;
  status: RecipientStatus;
  attempts: number;
  error: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  bouncedAt: string | null;
  updatedAt: string;
}
export interface Contact {
  id: string;
  email: string;
  name: string | null;
  fields: Record<string, string> | null;
  consent: boolean;
  consentSource: string | null;
  unsubscribedAt: string | null;
  suppressed: boolean;
  createdAt: string;
}
export interface Suppression {
  id: string;
  email: string;
  reason: string;
  detail: string | null;
  createdAt: string;
}
export interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
  updatedAt: string;
}
export interface CsvIssue {
  line: number;
  email: string;
  reason: string;
}
export interface CsvAnalysis {
  columns: string[];
  totalRows: number;
  valid: number;
  invalid: CsvIssue[];
  duplicates: CsvIssue[];
  suppressed: CsvIssue[];
  noConsent: CsvIssue[];
  alreadyContacts: number;
  hasSubjectColumn: boolean;
  hasMessageColumn: boolean;
  preview: { line: number; email: string; name: string | null; subject: string | null; message: string | null; fields: Record<string, string> }[];
}
export interface RenderedPreview {
  recipient: { id: string; email: string; name: string | null } | null;
  subject: string;
  text: string;
  html: string;
}

export function useEmailStatus() {
  return useQuery({ queryKey: ['email-status'], queryFn: () => api<EmailStatus>('/email/status'), staleTime: 60_000 });
}

export const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; color: string; bg: string }> = {
  DRAFT: { label: 'Draft', color: C.muted, bg: '#F1F5F9' },
  SCHEDULED: { label: 'Scheduled', color: C.blue, bg: C.blueSoft },
  SENDING: { label: 'Sending', color: C.violet, bg: '#F5F3FF' },
  SENT: { label: 'Sent', color: C.green, bg: C.greenSoft },
  CANCELLED: { label: 'Cancelled', color: C.muted, bg: '#F1F5F9' },
  FAILED: { label: 'Failed', color: C.red, bg: C.redSoft },
};
export const RECIPIENT_STATUS: Record<RecipientStatus, { label: string; color: string; bg: string }> = {
  QUEUED: { label: 'Queued', color: C.blue, bg: C.blueSoft },
  SENDING: { label: 'Sending', color: C.violet, bg: '#F5F3FF' },
  SENT: { label: 'Sent', color: C.green, bg: C.greenSoft },
  DELIVERED: { label: 'Delivered', color: C.green, bg: C.greenSoft },
  BOUNCED: { label: 'Bounced', color: C.red, bg: C.redSoft },
  FAILED: { label: 'Failed', color: C.red, bg: C.redSoft },
  SKIPPED: { label: 'Skipped', color: C.amber, bg: C.amberSoft },
  CANCELLED: { label: 'Cancelled', color: C.muted, bg: '#F1F5F9' },
};

/** Builds the multipart body for CSV endpoints. */
export function csvForm(file: File, consentConfirmed?: boolean) {
  const form = new FormData();
  form.append('file', file);
  if (consentConfirmed !== undefined) form.append('consentConfirmed', String(consentConfirmed));
  return form;
}
