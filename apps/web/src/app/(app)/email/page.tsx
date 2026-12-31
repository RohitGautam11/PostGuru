'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Mail, Plus, Search, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Btn, Card, ConfirmDialog, EmptyNote, Modal, PageLoader, TextInput } from '@/components/ui';
import { CampaignPill, ConsentCheckbox, CsvUploadPanel, SampleCsvLink, SendingStatusBanner } from '@/components/email/shared';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { csvForm, type Campaign, type Contact, type CsvAnalysis, type Suppression, type Template } from '@/lib/email';
import { useCan } from '@/lib/hooks';

type Tab = 'campaigns' | 'contacts' | 'suppression' | 'templates';
const TABS: { id: Tab; label: string }[] = [
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'suppression', label: 'Suppression list' },
  { id: 'templates', label: 'Templates' },
];

const th = 'px-4 py-2.5 text-left font-semibold';
const tableHead = { fontSize: 11, color: C.faint, background: '#F8FAFC', textTransform: 'uppercase' as const, letterSpacing: '0.04em' };

// ─── Campaigns ──────────────────────────────────────────────────────────────
function CampaignsTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['email-campaigns'],
    queryFn: () => api<Campaign[]>('/email/campaigns'),
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'SENDING' || c.status === 'SCHEDULED') ? 10_000 : false),
  });
  if (isLoading) return <PageLoader />;
  if (!data?.length) return <EmptyNote>No campaigns yet. Create one to email a CSV list or your saved contacts.</EmptyNote>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full" style={{ fontSize: 13 }}>
        <thead style={tableHead}>
          <tr>
            <th className={th}>Campaign</th>
            <th className={th}>Status</th>
            <th className={th}>Recipients</th>
            <th className={th}>Sent</th>
            <th className={th}>Bounced / failed</th>
            <th className={th}>When</th>
          </tr>
        </thead>
        <tbody>
          {data.map((c) => (
            <tr key={c.id} className="hover:bg-[#F8FAFC]" style={{ borderTop: `1px solid ${C.line}` }}>
              <td className="px-4 py-3">
                <Link href={`/email/campaigns/${c.id}`} className="hover:underline" style={{ fontWeight: 600, color: C.ink2 }}>
                  {c.name}
                </Link>
                <p className="max-w-[320px] truncate" style={{ fontSize: 12, color: C.faint }}>
                  {c.subject || '(no subject)'}
                </p>
              </td>
              <td className="px-4 py-3">
                <CampaignPill status={c.status} />
              </td>
              <td className="px-4 py-3">{c.stats.total.toLocaleString()}</td>
              <td className="px-4 py-3">{(c.stats.sent + c.stats.delivered).toLocaleString()}</td>
              <td className="px-4 py-3" style={{ color: c.stats.bounced + c.stats.failed ? C.red : C.faint }}>
                {(c.stats.bounced + c.stats.failed).toLocaleString()}
              </td>
              <td className="px-4 py-3" style={{ fontSize: 12, color: C.muted }}>
                {c.status === 'SCHEDULED' && c.scheduledAt
                  ? `Scheduled ${format(new Date(c.scheduledAt), 'MMM d, h:mm a')}`
                  : c.completedAt
                    ? `Finished ${format(new Date(c.completedAt), 'MMM d, h:mm a')}`
                    : `Created ${format(new Date(c.createdAt), 'MMM d')}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Contacts ───────────────────────────────────────────────────────────────
function ImportContactsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<CsvAnalysis | null>(null);
  const [consent, setConsent] = useState(false);
  const imp = useMutation({
    mutationFn: () => api<{ created: number; updated: number; skippedNoConsent: number }>('/email/contacts/import', { method: 'POST', body: csvForm(file!, consent) }),
    onSuccess: (r) => {
      toast.success(`Imported: ${r.created} new, ${r.updated} updated${r.skippedNoConsent ? `, ${r.skippedNoConsent} skipped (no consent)` : ''}`);
      qc.invalidateQueries({ queryKey: ['email-contacts'] });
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
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>Import contacts from CSV</h2>
            <p style={{ fontSize: 12.5, color: C.muted }}>Existing contacts are updated, never duplicated. Nothing is saved until you confirm.</p>
          </div>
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
          <Btn disabled={!file || !analysis?.valid || !consent} loading={imp.isPending} onClick={() => imp.mutate()}>
            Import {analysis ? (analysis.valid - analysis.noConsent.length).toLocaleString() : ''} contacts
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

function ContactsTab() {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [importing, setImporting] = useState(false);
  const [toDelete, setToDelete] = useState<Contact | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const q = useInfiniteQuery({
    queryKey: ['email-contacts', debounced],
    queryFn: ({ pageParam }) => api<{ items: Contact[]; total: number; nextCursor: string | null }>('/email/contacts', { query: { search: debounced, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/email/contacts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Contact deleted');
      qc.invalidateQueries({ queryKey: ['email-contacts'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const total = q.data?.pages[0]?.total ?? 0;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3" style={{ borderBottom: `1px solid ${C.line}` }}>
        <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl px-3 py-2" style={{ background: C.page, border: `1px solid ${C.line2}` }}>
          <Search size={13} color={C.faint2} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search email or name" className="flex-1 bg-transparent outline-none" style={{ fontSize: 13 }} aria-label="Search contacts" />
        </div>
        <span style={{ fontSize: 12, color: C.faint }}>{total.toLocaleString()} contacts</span>
        <SampleCsvLink />
        {canEdit && (
          <Btn size="sm" onClick={() => setImporting(true)}>
            <Upload size={13} /> Import CSV
          </Btn>
        )}
      </div>
      {q.isLoading ? (
        <PageLoader />
      ) : !items.length ? (
        <EmptyNote>{debounced ? 'No contacts match.' : 'No contacts yet. Import a CSV to get started.'}</EmptyNote>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full" style={{ fontSize: 13 }}>
            <thead style={tableHead}>
              <tr>
                <th className={th}>Email</th>
                <th className={th}>Name</th>
                <th className={th}>Status</th>
                <th className={th}>Source</th>
                <th className={th}>Added</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td className="px-4 py-2.5" style={{ color: C.ink2 }}>
                    {c.email}
                  </td>
                  <td className="px-4 py-2.5">{c.name ?? '—'}</td>
                  <td className="px-4 py-2.5" style={{ fontSize: 12, color: c.suppressed ? C.amber : C.green, fontWeight: 600 }}>
                    {c.unsubscribedAt ? 'Unsubscribed' : c.suppressed ? 'Suppressed' : 'Subscribed'}
                  </td>
                  <td className="max-w-[200px] truncate px-4 py-2.5" style={{ fontSize: 12, color: C.muted }}>
                    {c.consentSource ?? '—'}
                  </td>
                  <td className="px-4 py-2.5" style={{ fontSize: 12, color: C.muted }}>
                    {format(new Date(c.createdAt), 'MMM d, yyyy')}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {canEdit && (
                      <button onClick={() => setToDelete(c)} aria-label={`Delete ${c.email}`} className="rounded-lg p-1.5 hover:bg-red-50">
                        <Trash2 size={13} color={C.faint} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {q.hasNextPage && (
            <div className="flex justify-center py-3">
              <Btn variant="outline" size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                Load more
              </Btn>
            </div>
          )}
        </div>
      )}
      <ImportContactsDialog open={importing} onClose={() => setImporting(false)} />
      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="Delete contact?"
        description={`${toDelete?.email} is removed from your contacts. If they unsubscribed, they stay on the suppression list and will not be emailed again.`}
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          if (toDelete) del.mutate(toDelete.id);
          setToDelete(null);
        }}
      />
    </div>
  );
}

// ─── Suppression ────────────────────────────────────────────────────────────
const REASON: Record<string, string> = { unsubscribe: 'Unsubscribed', bounce: 'Bounced', complaint: 'Spam complaint', manual: 'Added manually' };

function SuppressionTab() {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const isAdmin = useCan('ADMIN');
  const [email, setEmail] = useState('');
  const { data, isLoading } = useQuery({ queryKey: ['email-suppressions'], queryFn: () => api<Suppression[]>('/email/suppressions') });
  const add = useMutation({
    mutationFn: () => api('/email/suppressions', { method: 'POST', body: { email: email.trim() } }),
    onSuccess: () => {
      setEmail('');
      toast.success('Added to the suppression list');
      qc.invalidateQueries({ queryKey: ['email-suppressions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/email/suppressions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Removed from the suppression list');
      qc.invalidateQueries({ queryKey: ['email-suppressions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div>
      <p className="px-4 pt-3" style={{ fontSize: 12.5, color: C.muted }}>
        Addresses here are never emailed by any campaign. Unsubscribes and bounces are added automatically; people who unsubscribed can only be re-added by subscribing again.
      </p>
      {canEdit && (
        <form
          className="flex flex-wrap gap-2 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim()) add.mutate();
          }}
        >
          <TextInput value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="email@example.com" style={{ maxWidth: 320 }} aria-label="Email to suppress" />
          <Btn type="submit" variant="outline" loading={add.isPending} disabled={!email.trim()}>
            Suppress address
          </Btn>
        </form>
      )}
      {isLoading ? (
        <PageLoader />
      ) : !data?.length ? (
        <EmptyNote>The suppression list is empty.</EmptyNote>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full" style={{ fontSize: 13 }}>
            <thead style={tableHead}>
              <tr>
                <th className={th}>Email</th>
                <th className={th}>Reason</th>
                <th className={th}>Detail</th>
                <th className={th}>Since</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.id} style={{ borderTop: `1px solid ${C.line}` }}>
                  <td className="px-4 py-2.5">{s.email}</td>
                  <td className="px-4 py-2.5">{REASON[s.reason] ?? s.reason}</td>
                  <td className="max-w-[280px] truncate px-4 py-2.5" style={{ fontSize: 12, color: C.muted }}>
                    {s.detail ?? '—'}
                  </td>
                  <td className="px-4 py-2.5" style={{ fontSize: 12, color: C.muted }}>
                    {format(new Date(s.createdAt), 'MMM d, yyyy')}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {isAdmin && (s.reason === 'manual' || s.reason === 'bounce') && (
                      <button onClick={() => remove.mutate(s.id)} style={{ fontSize: 12, fontWeight: 600, color: C.blue }}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Templates ──────────────────────────────────────────────────────────────
function TemplateEditor({ template, onClose }: { template: Partial<Template> | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  useEffect(() => {
    setName(template?.name ?? '');
    setSubject(template?.subject ?? '');
    setBody(template?.body ?? '');
  }, [template]);
  const save = useMutation({
    mutationFn: () =>
      api(template?.id ? `/email/templates/${template.id}` : '/email/templates', { method: template?.id ? 'PUT' : 'POST', body: { name: name.trim(), subject, body } }),
    onSuccess: () => {
      toast.success('Template saved');
      qc.invalidateQueries({ queryKey: ['email-templates'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={!!template} onClose={onClose} width={640}>
      <div className="flex flex-col gap-3" style={{ padding: 24 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>{template?.id ? 'Edit template' : 'New template'}</h2>
        <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Template name" maxLength={120} aria-label="Template name" />
        <TextInput value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject, e.g. Hi {{name | there}}" maxLength={250} aria-label="Subject" />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={10}
          placeholder={'Hi {{name | there}},\n\n…'}
          className="w-full rounded-xl px-4 py-3 outline-none focus:border-[#2563EB]"
          style={{ fontSize: 13, border: `1px solid ${C.border3}`, lineHeight: 1.6 }}
          aria-label="Body"
        />
        <p style={{ fontSize: 11.5, color: C.faint }}>Use {'{{name}}'}, {'{{email}}'} or any CSV column. Add a fallback with {'{{name | there}}'}.</p>
        <div className="flex justify-end gap-2">
          <Btn variant="outline" onClick={onClose}>
            Cancel
          </Btn>
          <Btn loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Save template
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

function TemplatesTab() {
  const qc = useQueryClient();
  const canEdit = useCan('EDITOR');
  const [editing, setEditing] = useState<Partial<Template> | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['email-templates'], queryFn: () => api<Template[]>('/email/templates') });
  const del = useMutation({
    mutationFn: (id: string) => api(`/email/templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['email-templates'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div>
      {canEdit && (
        <div className="flex justify-end px-4 py-3" style={{ borderBottom: `1px solid ${C.line}` }}>
          <Btn size="sm" onClick={() => setEditing({})}>
            <Plus size={13} /> New template
          </Btn>
        </div>
      )}
      {isLoading ? (
        <PageLoader />
      ) : !data?.length ? (
        <EmptyNote>No templates yet. Save reusable subjects and bodies here.</EmptyNote>
      ) : (
        <ul>
          {data.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-4 py-3" style={{ borderTop: `1px solid ${C.line}` }}>
              <div className="min-w-0 flex-1">
                <p style={{ fontSize: 13.5, fontWeight: 600, color: C.ink2 }}>{t.name}</p>
                <p className="truncate" style={{ fontSize: 12, color: C.faint }}>
                  {t.subject || '(no subject)'} · updated {format(new Date(t.updatedAt), 'MMM d')}
                </p>
              </div>
              {canEdit && (
                <>
                  <Btn size="sm" variant="outline" onClick={() => setEditing(t)}>
                    Edit
                  </Btn>
                  <button onClick={() => del.mutate(t.id)} aria-label={`Delete template ${t.name}`} className="rounded-lg p-1.5 hover:bg-red-50">
                    <Trash2 size={13} color={C.faint} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <TemplateEditor template={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function EmailView() {
  const params = useSearchParams();
  const router = useRouter();
  const canEdit = useCan('EDITOR');
  const tab = (TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'campaigns') as Tab;
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2" style={{ fontSize: 22, fontWeight: 800, color: C.ink, letterSpacing: '-0.03em' }}>
              <Mail size={20} /> Email Marketing
            </h1>
            <p style={{ fontSize: 13, color: C.faint }}>Upload a contact list, personalise each email from your CSV columns, and send now or on a schedule.</p>
          </div>
          {canEdit && (
            <Link href="/email/campaigns/new">
              <Btn>
                <Plus size={14} /> New campaign
              </Btn>
            </Link>
          )}
        </div>
        <SendingStatusBanner />
        <Card className="overflow-hidden">
          <div role="tablist" className="scrollbar-thin flex overflow-x-auto px-2" style={{ borderBottom: `1px solid ${C.line2}` }}>
            {TABS.map((t) => {
              const on = t.id === tab;
              return (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={on}
                  onClick={() => router.replace(`/email?tab=${t.id}`, { scroll: false })}
                  className="relative flex-shrink-0 px-3 py-3"
                  style={{ fontSize: 13, fontWeight: on ? 600 : 500, color: on ? C.ink : C.faint }}
                >
                  {t.label}
                  {on && <span className="absolute bottom-0 left-2 right-2 rounded-t-full" style={{ height: 2, background: C.blue }} />}
                </button>
              );
            })}
          </div>
          {tab === 'campaigns' && <CampaignsTab />}
          {tab === 'contacts' && <ContactsTab />}
          {tab === 'suppression' && <SuppressionTab />}
          {tab === 'templates' && <TemplatesTab />}
        </Card>
      </div>
    </div>
  );
}

export default function EmailPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <EmailView />
    </Suspense>
  );
}
