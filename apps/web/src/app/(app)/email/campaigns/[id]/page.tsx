'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { ArrowLeft, CalendarClock, RotateCcw, Send, Trash2, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Btn, Card, ConfirmDialog, EmptyNote, Modal, PageLoader, SectionTitle, TextInput } from '@/components/ui';
import { CampaignContentForm, contentBody, contentErrors, type CampaignContent } from '@/components/email/content-form';
import { CampaignPill, ConsentCheckbox, CsvUploadPanel, RecipientPill, SampleCsvLink, SendingStatusBanner, StatsGrid } from '@/components/email/shared';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { RECIPIENT_STATUS, csvForm, useEmailStatus, type CampaignDetail, type CsvAnalysis, type Recipient, type RecipientStatus, type RenderedPreview } from '@/lib/email';
import { useCan } from '@/lib/hooks';

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function Preview({ id, recipientId, version }: { id: string; recipientId?: string; version: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['email-preview', id, recipientId ?? null, version],
    queryFn: () => api<RenderedPreview>(`/email/campaigns/${id}/preview`, { method: 'POST', body: recipientId ? { recipientId } : {} }),
  });
  if (isLoading) return <div className="h-80 animate-pulse rounded-xl" style={{ background: '#F8FAFC' }} />;
  if (error || !data) return <p style={{ fontSize: 12.5, color: C.red }}>{errorMessage(error)}</p>;
  return (
    <div className="overflow-hidden rounded-xl" style={{ border: `1px solid ${C.line2}` }}>
      <div className="px-4 py-2.5" style={{ background: '#F8FAFC', borderBottom: `1px solid ${C.line2}`, fontSize: 12.5 }}>
        <p style={{ color: C.muted }}>
          To: <b style={{ color: C.ink2 }}>{data.recipient ? `${data.recipient.name ? `${data.recipient.name} ` : ''}<${data.recipient.email}>` : 'sample recipient (no recipients yet)'}</b>
        </p>
        <p style={{ color: C.muted }}>
          Subject: <b style={{ color: C.ink2 }}>{data.subject}</b>
        </p>
      </div>
      {/* Sandboxed: no scripts, no same-origin access, links cannot navigate this page. */}
      <iframe title="Email preview" srcDoc={data.html} sandbox="" className="block h-[460px] w-full bg-white" />
    </div>
  );
}

function ScheduleDialog({ open, onClose, onConfirm, loading }: { open: boolean; onClose: () => void; onConfirm: (iso: string) => void; loading: boolean }) {
  const [when, setWhen] = useState('');
  useEffect(() => {
    if (open) setWhen(toLocalInput(new Date(Date.now() + 60 * 60_000)));
  }, [open]);
  const date = when ? new Date(when) : null;
  const invalid = !date || Number.isNaN(date.getTime()) || date.getTime() < Date.now();
  return (
    <Modal open={open} onClose={onClose} width={420}>
      <div className="flex flex-col gap-3" style={{ padding: 24 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>Schedule campaign</h2>
        <TextInput type="datetime-local" value={when} min={toLocalInput(new Date())} onChange={(e) => setWhen(e.target.value)} aria-label="Send at" />
        <p style={{ fontSize: 12, color: C.muted }}>Time zone: {Intl.DateTimeFormat().resolvedOptions().timeZone}. Sending respects the server’s daily limit and rate.</p>
        <div className="flex justify-end gap-2">
          <Btn variant="outline" onClick={onClose}>
            Cancel
          </Btn>
          <Btn disabled={invalid} loading={loading} onClick={() => date && onConfirm(date.toISOString())}>
            Schedule
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

function Recipients({ id, editable, onPreview }: { id: string; editable: boolean; onPreview: (r: Recipient) => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RecipientStatus | ''>('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const q = useInfiniteQuery({
    queryKey: ['email-recipients', id, status, debounced],
    queryFn: ({ pageParam }) => api<{ items: Recipient[]; nextCursor: string | null }>(`/email/campaigns/${id}/recipients`, { query: { status, search: debounced, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  const remove = useMutation({
    mutationFn: (rid: string) => api(`/email/campaigns/${id}/recipients/${rid}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['email-recipients', id] });
      qc.invalidateQueries({ queryKey: ['email-campaign', id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div>
      <div className="flex flex-wrap gap-2 pb-3">
        <TextInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search email or name" style={{ maxWidth: 260, padding: '8px 12px' }} aria-label="Search recipients" />
        <select value={status} onChange={(e) => setStatus(e.target.value as RecipientStatus | '')} className="rounded-xl px-3 py-2 outline-none" style={{ fontSize: 13, border: `1px solid ${C.border3}`, background: '#fff' }} aria-label="Filter by status">
          <option value="">All statuses</option>
          {(Object.keys(RECIPIENT_STATUS) as RecipientStatus[]).map((s) => (
            <option key={s} value={s}>
              {RECIPIENT_STATUS[s].label}
            </option>
          ))}
        </select>
      </div>
      {q.isLoading ? (
        <PageLoader />
      ) : !items.length ? (
        <EmptyNote>No recipients{status || debounced ? ' match' : ' yet'}.</EmptyNote>
      ) : (
        <div className="overflow-x-auto rounded-xl" style={{ border: `1px solid ${C.line2}` }}>
          <table className="w-full" style={{ fontSize: 12.5 }}>
            <thead style={{ background: '#F8FAFC', color: C.faint, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Email</th>
                <th className="px-3 py-2 text-left font-semibold">Name</th>
                <th className="px-3 py-2 text-left font-semibold">Status</th>
                <th className="px-3 py-2 text-left font-semibold">Detail</th>
                <th className="px-3 py-2 text-left font-semibold">Updated</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td className="px-3 py-2" style={{ color: C.ink2 }}>
                    {r.email}
                  </td>
                  <td className="px-3 py-2">{r.name ?? '—'}</td>
                  <td className="px-3 py-2">
                    <RecipientPill status={r.status} />
                  </td>
                  <td className="max-w-[260px] truncate px-3 py-2" style={{ color: r.error ? C.red : C.faint }} title={r.error ?? undefined}>
                    {r.error ?? (r.attempts > 1 ? `${r.attempts} attempts` : '—')}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2" style={{ color: C.muted }}>
                    {format(new Date(r.deliveredAt ?? r.bouncedAt ?? r.sentAt ?? r.updatedAt), 'MMM d, h:mm a')}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button onClick={() => onPreview(r)} style={{ fontSize: 12, fontWeight: 600, color: C.blue }}>
                      Preview
                    </button>
                    {editable && (
                      <button onClick={() => remove.mutate(r.id)} aria-label={`Remove ${r.email}`} className="ml-2 rounded p-1 align-middle hover:bg-red-50">
                        <Trash2 size={12} color={C.faint} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {q.hasNextPage && (
            <div className="flex justify-center py-2.5">
              <Btn size="sm" variant="outline" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                Load more
              </Btn>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AddCsvDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<CsvAnalysis | null>(null);
  const [consent, setConsent] = useState(false);
  const add = useMutation({
    mutationFn: () => api<{ added: number; alreadyInCampaign: number; suppressed: number }>(`/email/campaigns/${id}/recipients/csv`, { method: 'POST', body: csvForm(file!, consent) }),
    onSuccess: (r) => {
      toast.success(`${r.added} added${r.alreadyInCampaign ? `, ${r.alreadyInCampaign} already in the campaign` : ''}${r.suppressed ? `, ${r.suppressed} suppressed` : ''}`);
      qc.invalidateQueries({ queryKey: ['email-campaign', id] });
      qc.invalidateQueries({ queryKey: ['email-recipients', id] });
      close();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  function close() {
    setFile(null);
    setAnalysis(null);
    setConsent(false);
    onClose();
  }
  return (
    <Modal open={open} onClose={close} width={760}>
      <div className="flex flex-col gap-4" style={{ padding: 24 }}>
        <div className="flex items-start justify-between gap-2">
          <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>Add recipients from CSV</h2>
          <SampleCsvLink />
        </div>
        <CsvUploadPanel
          file={file}
          analysis={analysis}
          onChange={(f, a) => {
            setFile(f);
            setAnalysis(a);
          }}
        />
        {analysis && <ConsentCheckbox value={consent} onChange={setConsent} />}
        <div className="flex justify-end gap-2">
          <Btn variant="outline" onClick={close}>
            Cancel
          </Btn>
          <Btn disabled={!file || !analysis?.valid || !consent} loading={add.isPending} onClick={() => add.mutate()}>
            Add recipients
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const { data: status } = useEmailStatus();
  const { data: c, isLoading, error } = useQuery({
    queryKey: ['email-campaign', id],
    queryFn: () => api<CampaignDetail>(`/email/campaigns/${id}`),
    refetchInterval: (q) => (q.state.data && ['SENDING', 'SCHEDULED'].includes(q.state.data.status) ? 5_000 : false),
  });
  const [content, setContent] = useState<CampaignContent | null>(null);
  const [previewFor, setPreviewFor] = useState<Recipient | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [confirm, setConfirm] = useState<'send' | 'cancel' | 'delete' | null>(null);
  const [addingCsv, setAddingCsv] = useState(false);

  useEffect(() => {
    if (c && !content) {
      setContent({ name: c.name, subject: c.subject, body: c.body, fromName: c.fromName ?? '', replyTo: c.replyTo ?? '', useRowContent: c.useRowContent });
    }
  }, [c, content]);

  const refresh = (data?: CampaignDetail) => {
    if (data) qc.setQueryData(['email-campaign', id], data);
    qc.invalidateQueries({ queryKey: ['email-campaign', id] });
    qc.invalidateQueries({ queryKey: ['email-recipients', id] });
    qc.invalidateQueries({ queryKey: ['email-campaigns'] });
    qc.invalidateQueries({ queryKey: ['email-status'] });
  };
  const action = useMutation({
    mutationFn: ({ path, body, method = 'POST' }: { path: string; body?: unknown; method?: 'POST' | 'PUT' | 'DELETE' }) => api<CampaignDetail>(`/email/campaigns/${id}${path}`, { method, body }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (isLoading) return <PageLoader />;
  if (error || !c) return <EmptyNote>{errorMessage(error) || 'Campaign not found'}</EmptyNote>;

  const editable = canEdit && (c.status === 'DRAFT' || c.status === 'SCHEDULED');
  const dirty =
    !!content &&
    (content.name !== c.name || content.subject !== c.subject || content.body !== c.body || content.fromName !== (c.fromName ?? '') || content.replyTo !== (c.replyTo ?? '') || content.useRowContent !== c.useRowContent);
  const formErrors = content ? contentErrors(content, c.useRowContent || content.useRowContent) : [];
  const canSend = editable && !!status?.configured && c.stats.queued > 0 && !dirty;
  const canRetry = canEdit && ['SENT', 'FAILED', 'CANCELLED', 'SENDING'].includes(c.status) && c.stats.failed + c.stats.cancelled > 0;
  const sendBlocker = !status?.configured
    ? 'Sending is disabled until SMTP is configured on the server.'
    : dirty
      ? 'Save your changes before sending.'
      : c.stats.queued === 0
        ? 'Add at least one recipient who can receive email.'
        : null;
  const version = c.updatedAt;

  async function save() {
    if (!content || formErrors.length) return toast.error(formErrors[0] ?? 'Nothing to save');
    const r = await action.mutateAsync({ path: '', method: 'PUT', body: contentBody(content) }).catch(() => null);
    if (r) {
      toast.success('Saved');
      setContent(null);
      refresh(r);
    }
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5">
        <div>
          <Link href="/email" className="mb-2 inline-flex items-center gap-1 hover:underline" style={{ fontSize: 12.5, color: C.muted }}>
            <ArrowLeft size={13} /> Email Marketing
          </Link>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-center gap-2" style={{ fontSize: 22, fontWeight: 800, color: C.ink, letterSpacing: '-0.03em' }}>
                {c.name} <CampaignPill status={c.status} />
              </h1>
              <p style={{ fontSize: 12.5, color: C.faint }}>
                Created {format(new Date(c.createdAt), 'MMM d, yyyy h:mm a')}
                {c.scheduledAt && c.status === 'SCHEDULED' ? ` · sends ${format(new Date(c.scheduledAt), 'MMM d, h:mm a')}` : ''}
                {c.startedAt ? ` · started ${format(new Date(c.startedAt), 'MMM d, h:mm a')}` : ''}
                {c.completedAt ? ` · finished ${format(new Date(c.completedAt), 'MMM d, h:mm a')}` : ''}
              </p>
            </div>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                {editable && (
                  <Btn
                    variant="outline"
                    disabled={!status?.configured || dirty}
                    title={!status?.configured ? 'SMTP is not configured' : dirty ? 'Save your changes first' : 'Sends a test to your own email address'}
                    loading={action.isPending && action.variables?.path === '/test'}
                    onClick={async () => {
                      const r = (await action.mutateAsync({ path: '/test' }).catch(() => null)) as unknown as { to: string } | null;
                      if (r) toast.success(`Test email sent to ${r.to}`);
                    }}
                  >
                    Send test
                  </Btn>
                )}
                {editable && (
                  <Btn variant="outline" disabled={!canSend} title={sendBlocker ?? undefined} onClick={() => setScheduling(true)}>
                    <CalendarClock size={14} /> {c.status === 'SCHEDULED' ? 'Reschedule' : 'Schedule'}
                  </Btn>
                )}
                {editable && (
                  <Btn disabled={!canSend} title={sendBlocker ?? undefined} onClick={() => setConfirm('send')}>
                    <Send size={14} /> Send now
                  </Btn>
                )}
                {canRetry && (
                  <Btn
                    variant="outline"
                    disabled={!status?.configured}
                    loading={action.isPending && action.variables?.path === '/retry'}
                    onClick={async () => {
                      const r = await action.mutateAsync({ path: '/retry' }).catch(() => null);
                      if (r) {
                        toast.success('Failed recipients re-queued');
                        refresh(r);
                      }
                    }}
                  >
                    <RotateCcw size={14} /> Retry failed
                  </Btn>
                )}
                {['DRAFT', 'SCHEDULED', 'SENDING'].includes(c.status) && (
                  <Btn variant="dangerSoft" onClick={() => setConfirm('cancel')}>
                    <XCircle size={14} /> Cancel
                  </Btn>
                )}
                {!['SCHEDULED', 'SENDING'].includes(c.status) && (
                  <Btn variant="ghost" onClick={() => setConfirm('delete')} aria-label="Delete campaign">
                    <Trash2 size={14} />
                  </Btn>
                )}
              </div>
            )}
          </div>
          {editable && sendBlocker && (
            <p style={{ fontSize: 12, color: C.amber, marginTop: 6 }}>{sendBlocker}</p>
          )}
          {c.lastError && (
            <p role="alert" className="mt-2 rounded-xl px-3 py-2" style={{ fontSize: 12.5, color: C.red, background: C.redSoft, border: `1px solid ${C.redBorder}` }}>
              {c.lastError}
            </p>
          )}
        </div>

        <SendingStatusBanner />
        <StatsGrid stats={c.stats as unknown as Record<string, number>} />

        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="flex flex-col gap-4 p-6">
            <div className="flex items-start justify-between gap-2">
              <SectionTitle title="Email" subtitle={editable ? 'Edit until the campaign starts sending.' : 'This campaign can no longer be edited.'} />
              {editable && dirty && (
                <div className="flex gap-2">
                  <Btn size="sm" variant="outline" onClick={() => setContent(null)}>
                    Discard
                  </Btn>
                  <Btn size="sm" loading={action.isPending && action.variables?.method === 'PUT'} onClick={save}>
                    Save
                  </Btn>
                </div>
              )}
            </div>
            {content && <CampaignContentForm value={content} onChange={setContent} columns={c.variables} rowContentAvailable={c.useRowContent || content.useRowContent} disabled={!editable} />}
          </Card>
          <Card className="flex flex-col gap-3 p-6">
            <div className="flex items-center justify-between gap-2">
              <SectionTitle title="Preview" subtitle={previewFor ? `As ${previewFor.email} will see it` : 'As the first recipient will see it'} />
              {previewFor && (
                <button onClick={() => setPreviewFor(null)} style={{ fontSize: 12, fontWeight: 600, color: C.blue }}>
                  Reset
                </button>
              )}
            </div>
            {dirty && <p style={{ fontSize: 12, color: C.amber }}>Preview shows the saved version. Save to see your changes.</p>}
            <Preview id={id} recipientId={previewFor?.id} version={version} />
          </Card>
        </div>

        <Card className="p-6">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <SectionTitle title="Recipients" subtitle="Status per address. Delivered and bounced need a provider webhook; otherwise “Sent” means the SMTP server accepted the email." />
            {canEdit && c.status === 'DRAFT' && (
              <Btn size="sm" variant="outline" onClick={() => setAddingCsv(true)}>
                Add from CSV
              </Btn>
            )}
          </div>
          <Recipients id={id} editable={canEdit && c.status === 'DRAFT'} onPreview={(r) => {
            setPreviewFor(r);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }} />
        </Card>

        <Card className="p-6">
          <SectionTitle title="Activity" />
          {!c.events.length ? (
            <EmptyNote>No activity yet.</EmptyNote>
          ) : (
            <ul className="mt-3 flex flex-col gap-1.5">
              {c.events.map((e) => (
                <li key={e.id} className="flex flex-wrap gap-x-3" style={{ fontSize: 12.5, color: C.body }}>
                  <span style={{ color: C.faint, minWidth: 120 }}>{format(new Date(e.createdAt), 'MMM d, h:mm:ss a')}</span>
                  <b style={{ color: C.ink2 }}>{e.type}</b>
                  {e.recipient && <span>{e.recipient.email}</span>}
                  {e.detail && <span style={{ color: C.muted }}>{e.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <ScheduleDialog
        open={scheduling}
        onClose={() => setScheduling(false)}
        loading={action.isPending && action.variables?.path === '/send'}
        onConfirm={async (iso) => {
          const r = await action.mutateAsync({ path: '/send', body: { scheduledAt: iso } }).catch(() => null);
          if (r) {
            toast.success(`Scheduled for ${format(new Date(iso), 'MMM d, h:mm a')}`);
            setScheduling(false);
            refresh(r);
          }
        }}
      />
      <AddCsvDialog id={id} open={addingCsv} onClose={() => setAddingCsv(false)} />
      <ConfirmDialog
        open={confirm === 'send'}
        onClose={() => setConfirm(null)}
        title={`Send to ${c.stats.queued.toLocaleString()} recipients now?`}
        description="Sending starts immediately and continues in the background at the server’s rate limit. You can cancel while it is sending; emails already sent cannot be recalled."
        confirmLabel="Send now"
        loading={action.isPending}
        onConfirm={async () => {
          const r = await action.mutateAsync({ path: '/send', body: {} }).catch(() => null);
          setConfirm(null);
          if (r) {
            const sent = r.stats.sent + r.stats.delivered;
            toast.success(r.status === 'SENT' ? `Campaign sent: ${sent} delivered to the mail server` : `Sending started: ${sent} sent so far`);
            refresh(r);
          }
        }}
      />
      <ConfirmDialog
        open={confirm === 'cancel'}
        onClose={() => setConfirm(null)}
        title="Cancel this campaign?"
        description="Recipients who have not been emailed yet are cancelled. You can retry them later."
        confirmLabel="Cancel campaign"
        danger
        loading={action.isPending}
        onConfirm={async () => {
          const r = await action.mutateAsync({ path: '/cancel' }).catch(() => null);
          setConfirm(null);
          if (r) {
            toast.success('Campaign cancelled');
            refresh(r);
          }
        }}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        title="Delete this campaign?"
        description="The campaign, its recipient list and its report are deleted. Contacts and the suppression list are kept."
        confirmLabel="Delete"
        danger
        loading={action.isPending}
        onConfirm={async () => {
          const r = await action.mutateAsync({ path: '', method: 'DELETE' }).catch(() => null);
          setConfirm(null);
          if (r) {
            toast.success('Campaign deleted');
            qc.invalidateQueries({ queryKey: ['email-campaigns'] });
            router.push('/email');
          }
        }}
      />
    </div>
  );
}
