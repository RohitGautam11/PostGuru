'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Btn, Card, SectionTitle } from '@/components/ui';
import { CampaignContentForm, EMPTY_CONTENT, contentBody, contentErrors, type CampaignContent } from '@/components/email/content-form';
import { ConsentCheckbox, CsvUploadPanel, SampleCsvLink, SendingStatusBanner } from '@/components/email/shared';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { csvForm, type CampaignDetail, type CsvAnalysis } from '@/lib/email';
import { useCan } from '@/lib/hooks';
import { newRequestKey } from '@/lib/utils';

type Audience = 'csv' | 'all';

export default function NewCampaignPage() {
  const router = useRouter();
  const canEdit = useCan('EDITOR');
  const [audience, setAudience] = useState<Audience>('csv');
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<CsvAnalysis | null>(null);
  const [consent, setConsent] = useState(false);
  const [content, setContent] = useState<CampaignContent>(EMPTY_CONTENT);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  // Same key for every attempt from this page: a double click or retry never creates two campaigns.
  const idempotencyKey = useRef(newRequestKey());

  const { data: contacts } = useQuery({
    queryKey: ['email-contacts', '', 'count'],
    queryFn: () => api<{ total: number }>('/email/contacts', { query: { limit: 1 } }),
    enabled: audience === 'all',
  });

  const rowContentAvailable = audience === 'csv' && !!analysis && (analysis.hasSubjectColumn || analysis.hasMessageColumn);
  const errors = [
    ...(audience === 'csv' && !analysis ? ['Upload a CSV with your recipients.'] : []),
    ...(audience === 'csv' && analysis && !analysis.valid ? ['The CSV has no valid email addresses.'] : []),
    ...(audience === 'csv' && analysis && !consent ? ['Confirm that the people on the list opted in.'] : []),
    ...(audience === 'all' && contacts && !contacts.total ? ['You have no saved contacts yet. Import a CSV first.'] : []),
    ...contentErrors(content, rowContentAvailable),
  ];

  async function create() {
    setShowErrors(true);
    if (errors.length) return;
    setSaving(true);
    let campaign: CampaignDetail;
    try {
      campaign = await api<CampaignDetail>('/email/campaigns', {
        method: 'POST',
        body: { audience, ...contentBody({ ...content, useRowContent: rowContentAvailable && content.useRowContent }), idempotencyKey: idempotencyKey.current },
      });
    } catch (e) {
      setSaving(false);
      return toast.error(errorMessage(e));
    }
    if (audience === 'csv' && file) {
      try {
        const r = await api<{ added: number; suppressed: number; alreadyInCampaign: number }>(`/email/campaigns/${campaign.id}/recipients/csv`, {
          method: 'POST',
          body: csvForm(file, consent),
        });
        toast.success(`Draft saved with ${r.added.toLocaleString()} recipients${r.suppressed ? ` (${r.suppressed} suppressed will be skipped)` : ''}`);
      } catch (e) {
        // The draft exists; the user can add the CSV again from the campaign page.
        toast.error(`The campaign was saved, but the recipients could not be added: ${errorMessage(e)}`);
      }
    } else {
      toast.success(`Draft saved with ${campaign.stats.total.toLocaleString()} recipients`);
    }
    router.push(`/email/campaigns/${campaign.id}`);
  }

  if (!canEdit) {
    return <p className="p-8" style={{ fontSize: 13, color: C.muted }}>You need editor access to create campaigns.</p>;
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="mx-auto flex max-w-[960px] flex-col gap-5">
        <div>
          <Link href="/email" className="mb-2 inline-flex items-center gap-1 hover:underline" style={{ fontSize: 12.5, color: C.muted }}>
            <ArrowLeft size={13} /> Email Marketing
          </Link>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: C.ink, letterSpacing: '-0.03em' }}>New email campaign</h1>
          <p style={{ fontSize: 13, color: C.faint }}>Choose who receives it, write the email, then review and send from the next screen.</p>
        </div>
        <SendingStatusBanner />

        <Card className="flex flex-col gap-4 p-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <SectionTitle title="1. Recipients" subtitle="Upload a CSV for this campaign, or send to everyone in your saved contacts." />
            <SampleCsvLink />
          </div>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Audience">
            {(
              [
                { id: 'csv', title: 'Upload a CSV', text: 'email, name, subject, message and any extra columns' },
                { id: 'all', title: 'All saved contacts', text: contacts ? `${contacts.total.toLocaleString()} contacts (suppressed ones are skipped)` : 'Everyone who has not unsubscribed' },
              ] as const
            ).map((o) => (
              <button
                key={o.id}
                role="radio"
                aria-checked={audience === o.id}
                onClick={() => setAudience(o.id)}
                className="rounded-xl px-4 py-3 text-left transition-colors"
                style={{ border: `1.5px solid ${audience === o.id ? C.blue : C.line2}`, background: audience === o.id ? C.blueTint : '#fff' }}
              >
                <p className="flex items-center gap-1.5" style={{ fontSize: 13.5, fontWeight: 600, color: C.ink2 }}>
                  {o.id === 'all' && <Users size={14} />} {o.title}
                </p>
                <p style={{ fontSize: 12, color: C.muted }}>{o.text}</p>
              </button>
            ))}
          </div>
          {audience === 'csv' && (
            <>
              <CsvUploadPanel
                file={file}
                analysis={analysis}
                onChange={(f, a) => {
                  setFile(f);
                  setAnalysis(a);
                  if (a && (a.hasSubjectColumn || a.hasMessageColumn)) setContent((c) => ({ ...c, useRowContent: true }));
                }}
              />
              {analysis && <ConsentCheckbox value={consent} onChange={setConsent} />}
            </>
          )}
        </Card>

        <Card className="flex flex-col gap-4 p-6">
          <SectionTitle title="2. Email" subtitle="Personalise with {{variables}} from your CSV columns. You can preview every recipient’s version before sending." />
          <CampaignContentForm value={content} onChange={setContent} columns={audience === 'csv' ? (analysis?.columns ?? []) : []} rowContentAvailable={rowContentAvailable} />
        </Card>

        {showErrors && errors.length > 0 && (
          <ul role="alert" className="rounded-xl px-4 py-3" style={{ background: C.redSoft, border: `1px solid ${C.redBorder}` }}>
            {errors.map((e) => (
              <li key={e} style={{ fontSize: 12.5, color: C.red }}>
                • {e}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Link href="/email">
            <Btn variant="outline">Cancel</Btn>
          </Link>
          <Btn loading={saving} onClick={create}>
            Save draft &amp; review
          </Btn>
        </div>
      </div>
    </div>
  );
}
