'use client';

import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Ban, CheckCircle2, Clock, Info, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Btn, Modal, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { PLATFORMS, PlatformBadge } from '@/lib/platforms';
import type { InboxThread, Provider } from '@/lib/types';
import { newRequestKey } from '@/lib/utils';

export type DeliveryStatus = 'SENT' | 'FAILED' | 'UNSUPPORTED' | 'PENDING';

export interface ProviderInboxCaps {
  provider: Provider;
  displayName: string;
  readComments: boolean;
  replyToComments: boolean;
  hideComments: boolean;
  deleteComments: boolean;
  readMessages: boolean;
  sendMessages: boolean;
  notes: string[];
  connected: boolean;
}
export interface InboxCapabilities {
  plan: { name: string; inbox: string; canReplyComments: boolean; canSendMessages: boolean };
  providers: ProviderInboxCaps[];
}
export interface DeliveryResult {
  threadId: string;
  deliveryId: string | null;
  provider: Provider | null;
  account: { id: string; name: string } | null;
  status: DeliveryStatus;
  error: string | null;
  duplicate: boolean;
}
export interface DeliveryLogEntry {
  id: string;
  provider: Provider;
  kind: string;
  text: string;
  status: DeliveryStatus;
  error: string | null;
  userName: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  threadId?: string;
}

export function useInboxCapabilities() {
  return useQuery({ queryKey: ['inbox-capabilities'], queryFn: () => api<InboxCapabilities>('/inbox/capabilities'), staleTime: 5 * 60_000 });
}

const isDmThread = (t: { type: string }) => t.type === 'dm' || t.type === 'page_message';

/** Why a reply to this thread cannot be sent, or null when the platform and plan allow it. */
export function replyBlocker(t: InboxThread, caps?: InboxCapabilities): string | null {
  if (!caps) return null;
  const p = caps.providers.find((x) => x.provider === t.provider);
  const dm = isDmThread(t);
  if (dm && !caps.plan.canSendMessages) return `Your ${caps.plan.name} plan cannot send direct messages.`;
  if (!dm && !caps.plan.canReplyComments) return `Your ${caps.plan.name} plan is view-only for the inbox.`;
  if (!p) return null;
  if (dm && !p.sendMessages) return p.notes[0] ?? `${p.displayName} does not allow sending messages through its API.`;
  if (!dm && !p.replyToComments) return p.notes[0] ?? `${p.displayName} does not allow comment replies through its API.`;
  return null;
}

export const STATUS_STYLE: Record<DeliveryStatus, { label: string; color: string; bg: string; icon: React.ReactNode }> = {
  SENT: { label: 'Sent', color: C.green, bg: C.greenSoft, icon: <CheckCircle2 size={13} /> },
  FAILED: { label: 'Failed', color: C.red, bg: C.redSoft, icon: <XCircle size={13} /> },
  UNSUPPORTED: { label: 'Not supported', color: C.amber, bg: C.amberSoft, icon: <Ban size={13} /> },
  PENDING: { label: 'Sending', color: C.blue, bg: C.blueSoft, icon: <Clock size={13} /> },
};

export function StatusPill({ status }: { status: DeliveryStatus }) {
  const s = STATUS_STYLE[status];
  return (
    <span className="inline-flex flex-shrink-0 items-center gap-1 rounded-full px-2 py-0.5" style={{ fontSize: 11, fontWeight: 600, color: s.color, background: s.bg }}>
      {s.icon} {s.label}
    </span>
  );
}

/**
 * Sends one reply to several threads across platforms in a single action. Each thread is delivered through its
 * own platform's API; the result list shows what was sent, what failed and what the platform does not support.
 */
export function BulkReplyDialog({
  open,
  onClose,
  threads,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  threads: InboxThread[];
  onDone: () => void;
}) {
  const { data: caps } = useInboxCapabilities();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<DeliveryResult[] | null>(null);
  // One key per composed message: a retried request (double click, network retry) never sends twice.
  const [requestKey, setRequestKey] = useState(newRequestKey);

  const blocked = useMemo(() => threads.map((t) => ({ t, why: replyBlocker(t, caps) })), [threads, caps]);
  const sendable = blocked.filter((b) => !b.why).length;
  const xSelected = threads.some((t) => t.provider === 'X');
  const tooLong = xSelected && text.length > 280;

  function close() {
    if (sending) return;
    if (results) {
      setText('');
      setResults(null);
      setRequestKey(newRequestKey());
    }
    onClose();
  }

  async function send() {
    setSending(true);
    try {
      const r = await api<{ results: DeliveryResult[]; summary: Record<string, number> }>('/inbox/bulk-reply', {
        method: 'POST',
        body: { threadIds: threads.map((t) => t.id), text: text.trim(), requestKey },
      });
      setResults(r.results);
      const { sent, failed, unsupported } = r.summary;
      if (sent === r.summary.total) toast.success(`Sent to ${sent} conversation${sent === 1 ? '' : 's'}`);
      else toast.warning(`${sent} sent · ${failed} failed · ${unsupported} not supported`);
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  const byId = new Map(threads.map((t) => [t.id, t]));

  return (
    <Modal open={open} onClose={close} width={600}>
      <div style={{ padding: 24 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>{results ? 'Delivery results' : `Reply to ${threads.length} conversation${threads.length === 1 ? '' : 's'}`}</h2>
        <p style={{ fontSize: 12.5, color: C.muted, marginTop: 4 }}>
          {results
            ? 'Each conversation was sent through its own platform. Failed ones can be retried from the conversation.'
            : 'The same text is sent to every selected comment or message, each through its own platform’s API.'}
        </p>

        {!results && (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              maxLength={2000}
              autoFocus
              placeholder="Write your reply…"
              className="mt-4 w-full resize-y rounded-xl px-3 py-2.5 outline-none focus:border-[#2563EB]"
              style={{ fontSize: 13.5, border: `1px solid ${C.border3}`, color: C.ink, lineHeight: 1.55 }}
              aria-label="Reply text"
            />
            <div className="mt-1 flex justify-between" style={{ fontSize: 11.5, color: tooLong ? C.red : C.faint }}>
              <span>{tooLong ? 'X allows at most 280 characters.' : ''}</span>
              <span>
                {text.length}
                {xSelected ? ' / 280' : ' / 2000'}
              </span>
            </div>
          </>
        )}

        <ul className="scrollbar-thin mt-3 flex max-h-72 flex-col gap-1.5 overflow-y-auto" aria-label="Selected conversations">
          {(results ?? blocked.map(({ t }) => ({ threadId: t.id }) as Partial<DeliveryResult> & { threadId: string })).map((r) => {
            const t = byId.get(r.threadId);
            const why = !results && t ? replyBlocker(t, caps) : null;
            return (
              <li key={r.threadId} className="flex items-start gap-2.5 rounded-xl px-3 py-2" style={{ background: '#F8FAFC', border: `1px solid ${C.line2}` }}>
                {t && <PlatformBadge provider={t.provider} size="sm" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate" style={{ fontSize: 12.5, fontWeight: 600, color: C.ink2 }}>
                    {t?.author.name ?? r.threadId}
                    <span style={{ fontWeight: 400, color: C.faint }}> · {t ? `${isDmThread(t) ? 'Message' : 'Comment'} on ${PLATFORMS[t.provider].short}` : ''}</span>
                  </p>
                  {(why || r.error) && <p style={{ fontSize: 11.5, color: r.status === 'FAILED' ? C.red : C.amber, marginTop: 2 }}>{why ?? r.error}</p>}
                  {r.duplicate && <p style={{ fontSize: 11.5, color: C.faint, marginTop: 2 }}>Already sent with this request; not sent again.</p>}
                </div>
                {results && r.status ? <StatusPill status={r.status} /> : why ? <StatusPill status="UNSUPPORTED" /> : null}
              </li>
            );
          })}
        </ul>

        {!results && caps && sendable < threads.length && (
          <p className="mt-3 flex items-start gap-1.5" style={{ fontSize: 12, color: C.amber }}>
            <Info size={13} className="mt-0.5 flex-shrink-0" />
            {threads.length - sendable} of {threads.length} cannot be answered through their platform’s API. They will be reported as not supported and nothing is sent to them.
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <Btn variant="outline" onClick={close} disabled={sending}>
            {results ? 'Done' : 'Cancel'}
          </Btn>
          {!results && (
            <Btn onClick={send} loading={sending} disabled={!text.trim() || tooLong || sendable === 0}>
              Send to {sendable}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Per-platform matrix of what the inbox can do, so unsupported actions are explained instead of failing silently. */
export function CapabilitiesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading } = useInboxCapabilities();
  const yes = (v: boolean) => (v ? <CheckCircle2 size={14} color={C.green} aria-label="Supported" /> : <Ban size={14} color={C.ghost} aria-label="Not supported" />);
  return (
    <Modal open={open} onClose={onClose} width={760}>
      <div style={{ padding: 24 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700, color: C.ink }}>What the inbox supports per platform</h2>
        {data && (
          <p style={{ fontSize: 12.5, color: C.muted, marginTop: 4 }}>
            Plan: {data.plan.name} · comment replies {data.plan.canReplyComments ? 'allowed' : 'not included'} · direct messages {data.plan.canSendMessages ? 'allowed' : 'not included'}
          </p>
        )}
        {isLoading || !data ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left" style={{ fontSize: 12.5 }}>
              <thead>
                <tr style={{ color: C.faint, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <th className="py-2 pr-3 font-semibold">Platform</th>
                  <th className="px-2 py-2 text-center font-semibold">Read comments</th>
                  <th className="px-2 py-2 text-center font-semibold">Reply</th>
                  <th className="px-2 py-2 text-center font-semibold">Hide</th>
                  <th className="px-2 py-2 text-center font-semibold">Delete</th>
                  <th className="px-2 py-2 text-center font-semibold">Read DMs</th>
                  <th className="px-2 py-2 text-center font-semibold">Send DMs</th>
                </tr>
              </thead>
              <tbody>
                {data.providers.map((p) => (
                  <tr key={p.provider} style={{ borderTop: `1px solid ${C.line}` }}>
                    <td className="py-2.5 pr-3">
                      <span className="flex items-center gap-2" style={{ fontWeight: 600, color: C.ink2 }}>
                        <PlatformBadge provider={p.provider} size="sm" /> {p.displayName}
                        {!p.connected && <span style={{ fontSize: 10.5, fontWeight: 500, color: C.faint }}>not connected</span>}
                      </span>
                      {p.notes.map((n) => (
                        <p key={n} style={{ fontSize: 11, color: C.muted, marginTop: 2, maxWidth: 260 }}>
                          {n}
                        </p>
                      ))}
                    </td>
                    {[p.readComments, p.replyToComments, p.hideComments, p.deleteComments, p.readMessages, p.sendMessages].map((v, i) => (
                      <td key={i} className="px-2 py-2.5">
                        <span className="flex justify-center">{yes(v)}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-5 flex justify-end">
          <Btn variant="outline" onClick={onClose}>
            Close
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

/** Delivery history for one conversation: every reply attempt with its status and the platform's error. */
export function DeliveryLog({ threadId }: { threadId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['inbox-deliveries', threadId],
    queryFn: () => api<DeliveryLogEntry[]>(`/inbox/threads/${threadId}/deliveries`),
    refetchInterval: 30_000,
  });
  if (isLoading) return null;
  if (!data?.length) return <p style={{ fontSize: 12, color: C.faint }}>No replies sent from PostGuru yet.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {data.slice(0, 10).map((d) => (
        <li key={d.id} className="rounded-xl px-3 py-2" style={{ background: '#F8FAFC', border: `1px solid ${C.line2}` }}>
          <div className="flex items-center justify-between gap-2">
            <StatusPill status={d.status} />
            <span style={{ fontSize: 10.5, color: C.faint }}>{format(new Date(d.updatedAt), 'MMM d, h:mm a')}</span>
          </div>
          <p className="mt-1 line-clamp-2" style={{ fontSize: 12, color: C.body }}>
            {d.text}
          </p>
          {d.error && <p style={{ fontSize: 11, color: d.status === 'FAILED' ? C.red : C.amber, marginTop: 2 }}>{d.error}</p>}
          <p style={{ fontSize: 10.5, color: C.faint, marginTop: 2 }}>
            {d.userName ?? 'Someone'} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'}
          </p>
        </li>
      ))}
    </ul>
  );
}
