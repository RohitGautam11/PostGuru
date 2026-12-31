'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { FieldLabel, TextInput } from '@/components/ui';
import { api } from '@/lib/api';
import { C } from '@/lib/design';
import type { Template } from '@/lib/email';

export interface CampaignContent {
  name: string;
  subject: string;
  body: string;
  fromName: string;
  replyTo: string;
  useRowContent: boolean;
}
export const EMPTY_CONTENT: CampaignContent = { name: '', subject: '', body: '', fromName: '', replyTo: '', useRowContent: false };

/** Request body for the campaign create / update endpoints (empty optional fields are omitted). */
export function contentBody(c: CampaignContent) {
  return {
    name: c.name.trim(),
    subject: c.subject,
    body: c.body,
    useRowContent: c.useRowContent,
    ...(c.fromName.trim() ? { fromName: c.fromName.trim() } : {}),
    ...(c.replyTo.trim() ? { replyTo: c.replyTo.trim() } : {}),
  };
}

/** Problems that would block saving; shown inline so the user can fix them before submitting. */
export function contentErrors(c: CampaignContent, rowContentAvailable: boolean): string[] {
  const out: string[] = [];
  if (!c.name.trim()) out.push('Give the campaign a name.');
  const rowCovers = c.useRowContent && rowContentAvailable;
  if (!c.subject.trim() && !rowCovers) out.push('Add a subject line.');
  if (!c.body.trim() && !rowCovers) out.push('Write the email body.');
  if (c.replyTo.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.replyTo.trim())) out.push('Reply-to must be a valid email address.');
  return out;
}

export function CampaignContentForm({
  value,
  onChange,
  columns,
  rowContentAvailable,
  disabled,
}: {
  value: CampaignContent;
  onChange: (v: CampaignContent) => void;
  /** CSV columns available as {{variables}}. */
  columns: string[];
  rowContentAvailable: boolean;
  disabled?: boolean;
}) {
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const { data: templates } = useQuery({ queryKey: ['email-templates'], queryFn: () => api<Template[]>('/email/templates') });
  const set = (patch: Partial<CampaignContent>) => onChange({ ...value, ...patch });
  const vars = Array.from(new Set(['name', 'email', ...columns.filter((c) => !['subject', 'message', 'consent'].includes(c))]));

  function insertVar(v: string) {
    const token = v === 'name' ? '{{name | there}}' : `{{${v}}}`;
    const el = bodyRef.current;
    if (!el) return set({ body: value.body + token });
    const start = el.selectionStart ?? value.body.length;
    const end = el.selectionEnd ?? start;
    set({ body: value.body.slice(0, start) + token + value.body.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <fieldset disabled={disabled} className="flex flex-col gap-4">
      {!!templates?.length && (
        <div>
          <FieldLabel>Start from a template</FieldLabel>
          <select
            className="w-full rounded-xl px-3 py-2.5 outline-none"
            style={{ fontSize: 13, border: `1px solid ${C.border3}`, background: '#fff' }}
            defaultValue=""
            onChange={(e) => {
              const t = templates.find((x) => x.id === e.target.value);
              if (t) set({ subject: t.subject, body: t.body });
            }}
            aria-label="Template"
          >
            <option value="">Choose a template…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div>
        <FieldLabel>Campaign name (internal)</FieldLabel>
        <TextInput value={value.name} onChange={(e) => set({ name: e.target.value })} maxLength={150} placeholder="e.g. January newsletter" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <FieldLabel>From name (optional)</FieldLabel>
          <TextInput value={value.fromName} onChange={(e) => set({ fromName: e.target.value })} maxLength={100} placeholder="Your brand" />
        </div>
        <div>
          <FieldLabel>Reply-to (optional)</FieldLabel>
          <TextInput value={value.replyTo} onChange={(e) => set({ replyTo: e.target.value })} type="email" maxLength={254} placeholder="hello@yourbrand.com" />
        </div>
      </div>
      {rowContentAvailable && (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5" style={{ border: `1px solid ${C.line2}` }}>
          <input type="checkbox" checked={value.useRowContent} onChange={(e) => set({ useRowContent: e.target.checked })} className="mt-0.5 h-4 w-4 accent-[#2563EB]" />
          <span style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.5 }}>
            Use each row’s own <b>subject</b> and <b>message</b> columns from the CSV. Rows with an empty subject or message fall back to the text below.
          </span>
        </label>
      )}
      <div>
        <FieldLabel>Subject{value.useRowContent && rowContentAvailable ? ' (fallback)' : ''}</FieldLabel>
        <TextInput value={value.subject} onChange={(e) => set({ subject: e.target.value })} maxLength={250} placeholder="Hi {{name | there}}, here is what’s new" />
      </div>
      <div>
        <FieldLabel>Message{value.useRowContent && rowContentAvailable ? ' (fallback)' : ''}</FieldLabel>
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span style={{ fontSize: 11.5, color: C.faint }}>Insert:</span>
          {vars.map((v) => (
            <button key={v} type="button" onClick={() => insertVar(v)} className="rounded-full px-2 py-0.5 hover:bg-[#EFF6FF]" style={{ fontSize: 11.5, fontWeight: 600, color: C.blue, border: `1px solid ${C.blueBorder}` }}>
              {`{{${v}}}`}
            </button>
          ))}
        </div>
        <textarea
          ref={bodyRef}
          value={value.body}
          onChange={(e) => set({ body: e.target.value })}
          rows={12}
          maxLength={100_000}
          placeholder={'Hi {{name | there}},\n\nWrite your message here. Blank lines start a new paragraph; links are clickable.'}
          className="w-full rounded-xl px-4 py-3 outline-none focus:border-[#2563EB]"
          style={{ fontSize: 13.5, border: `1px solid ${C.border3}`, lineHeight: 1.6 }}
          aria-label="Message"
        />
        <p style={{ fontSize: 11.5, color: C.faint, marginTop: 4 }}>
          {'{{name | there}}'} uses “there” when a row has no name. An unsubscribe link and your postal address are added to every email automatically.
        </p>
      </div>
    </fieldset>
  );
}
