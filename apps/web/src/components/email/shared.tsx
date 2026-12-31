'use client';

import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { CAMPAIGN_STATUS, RECIPIENT_STATUS, csvForm, useEmailStatus, type CampaignStatus, type CsvAnalysis, type CsvIssue, type RecipientStatus } from '@/lib/email';

export function Pill({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <span className="inline-flex flex-shrink-0 items-center rounded-full px-2 py-0.5" style={{ fontSize: 11, fontWeight: 600, color, background: bg }}>
      {label}
    </span>
  );
}
export const CampaignPill = ({ status }: { status: CampaignStatus }) => <Pill {...CAMPAIGN_STATUS[status]} />;
export const RecipientPill = ({ status }: { status: RecipientStatus }) => <Pill {...RECIPIENT_STATUS[status]} />;

/** Tells the user up front whether email can actually be sent from this server, and what is missing. */
export function SendingStatusBanner() {
  const { data } = useEmailStatus();
  if (!data) return null;
  if (!data.configured) {
    return (
      <div role="status" className="flex items-start gap-3 rounded-2xl px-4 py-3" style={{ background: C.amberSoft, border: `1px solid ${C.amberBorder}` }}>
        <AlertTriangle size={16} color={C.amber} className="mt-0.5 flex-shrink-0" />
        <div style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.55 }}>
          <b>Email sending is not configured on this server.</b> You can import contacts, build campaigns and preview them, but sending
          and test emails stay disabled until an administrator sets the SMTP settings (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and
          MARKETING_EMAIL_FROM). Nothing is reported as sent until it really is.
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-2xl bg-white px-4 py-3" style={{ border: `1px solid ${C.line2}`, fontSize: 12.5, color: C.body }}>
      <span className="flex items-center gap-1.5" style={{ color: C.green, fontWeight: 600 }}>
        <CheckCircle2 size={14} /> Sending enabled
      </span>
      <span>From: {data.from}</span>
      <span>
        Today: {data.sentToday.toLocaleString()} / {data.dailyLimit.toLocaleString()}
      </span>
      <span>Rate: {data.ratePerMinute}/min</span>
      <span>{data.deliveryTracking ? 'Delivery & bounce tracking on' : 'Delivery tracking off (no provider webhook configured)'}</span>
      {!data.companyAddressSet && <span style={{ color: C.amber }}>Add COMPANY_ADDRESS so the footer carries your postal address.</span>}
    </div>
  );
}

export function SampleCsvLink() {
  return (
    <a href="/api/email/sample.csv" download className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 transition-colors hover:bg-[#F8FAFC]" style={{ fontSize: 12.5, fontWeight: 600, color: C.blue, border: `1px solid ${C.blueBorder}` }}>
      <Download size={13} /> Sample CSV
    </a>
  );
}

function IssueList({ title, items, color }: { title: string; items: CsvIssue[]; color: string }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, 5);
  return (
    <div className="rounded-xl px-3 py-2.5" style={{ background: '#F8FAFC', border: `1px solid ${C.line2}` }}>
      <p style={{ fontSize: 12, fontWeight: 700, color }}>
        {title} · {items.length}
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {shown.map((i) => (
          <li key={`${i.line}-${i.email}`} style={{ fontSize: 11.5, color: C.body }}>
            Line {i.line}: <span style={{ fontFamily: 'ui-monospace, monospace' }}>{i.email || '(empty)'}</span> — {i.reason}
          </li>
        ))}
      </ul>
      {items.length > 5 && (
        <button onClick={() => setAll((v) => !v)} style={{ fontSize: 11.5, fontWeight: 600, color: C.blue, marginTop: 4 }}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
}

/**
 * CSV picker with server-side validation: the file is analysed (not saved) and the user sees valid rows,
 * invalid emails, duplicates, suppressed and non-consenting addresses before anything is imported.
 */
export function CsvUploadPanel({
  file,
  analysis,
  onChange,
}: {
  file: File | null;
  analysis: CsvAnalysis | null;
  onChange: (file: File | null, analysis: CsvAnalysis | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  async function pick(f: File | undefined) {
    if (!f) return;
    setError(null);
    if (!/\.csv$/i.test(f.name) && !/csv|text\/plain|excel/.test(f.type)) return setError('Choose a .csv file.');
    if (f.size > 5 * 1024 * 1024) return setError('The CSV is larger than 5 MB. Split it into smaller files.');
    setBusy(true);
    try {
      const a = await api<CsvAnalysis>('/email/csv/preview', { method: 'POST', body: csvForm(f) });
      onChange(f, a);
    } catch (e) {
      onChange(null, null);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {!file ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files[0]);
          }}
          className="flex cursor-pointer flex-col items-center justify-center rounded-2xl px-6 py-10 text-center transition-colors"
          style={{ border: `1.5px dashed ${drag ? C.blue : '#CBD5E1'}`, background: drag ? C.blueTint : '#F8FAFC' }}
        >
          {busy ? <Spinner /> : <Upload size={22} color={C.faint} />}
          <p style={{ fontSize: 13.5, fontWeight: 600, color: C.ink2, marginTop: 8 }}>{busy ? 'Checking your file…' : 'Drop a CSV here or click to choose'}</p>
          <p style={{ fontSize: 12, color: C.faint, marginTop: 2 }}>Columns: email (required), name, subject, message, consent and any extra fields. Up to 10,000 rows, 5 MB.</p>
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-xl px-3 py-2.5" style={{ border: `1px solid ${C.line2}` }}>
          <FileSpreadsheet size={18} color={C.green} />
          <div className="min-w-0 flex-1">
            <p className="truncate" style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>
              {file.name}
            </p>
            {analysis && (
              <p style={{ fontSize: 11.5, color: C.muted }}>
                {analysis.totalRows.toLocaleString()} rows · {analysis.valid.toLocaleString()} valid · columns: {analysis.columns.join(', ')}
              </p>
            )}
          </div>
          <button onClick={() => onChange(null, null)} aria-label="Remove file" className="rounded-lg p-1 hover:bg-slate-50">
            <X size={14} color={C.faint} />
          </button>
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        hidden
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {error && (
        <p role="alert" style={{ fontSize: 12.5, color: C.red }}>
          {error}
        </p>
      )}
      {analysis && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              { k: 'Valid', v: analysis.valid, c: C.green },
              { k: 'Invalid', v: analysis.invalid.length, c: analysis.invalid.length ? C.red : C.muted },
              { k: 'Duplicates', v: analysis.duplicates.length, c: analysis.duplicates.length ? C.amber : C.muted },
              { k: 'Suppressed', v: analysis.suppressed.length, c: analysis.suppressed.length ? C.amber : C.muted },
              { k: 'No consent', v: analysis.noConsent.length, c: analysis.noConsent.length ? C.amber : C.muted },
            ].map((s) => (
              <div key={s.k} className="rounded-xl bg-white px-3 py-2" style={{ border: `1px solid ${C.line2}` }}>
                <p style={{ fontSize: 11, color: C.faint }}>{s.k}</p>
                <p style={{ fontSize: 18, fontWeight: 700, color: s.c }}>{s.v.toLocaleString()}</p>
              </div>
            ))}
          </div>
          <IssueList title="Invalid rows (skipped)" items={analysis.invalid} color={C.red} />
          <IssueList title="Duplicate emails (only the first row is used)" items={analysis.duplicates} color={C.amber} />
          <IssueList title="Suppressed (will not be emailed)" items={analysis.suppressed} color={C.amber} />
          <IssueList title="Consent column says no (skipped)" items={analysis.noConsent} color={C.amber} />
          {analysis.preview.length > 0 && (
            <div className="overflow-x-auto rounded-xl" style={{ border: `1px solid ${C.line2}` }}>
              <table className="w-full text-left" style={{ fontSize: 12 }}>
                <thead style={{ background: '#F8FAFC', color: C.faint }}>
                  <tr>
                    <th className="px-3 py-2 font-semibold">Line</th>
                    <th className="px-3 py-2 font-semibold">Email</th>
                    <th className="px-3 py-2 font-semibold">Name</th>
                    {analysis.hasSubjectColumn && <th className="px-3 py-2 font-semibold">Subject</th>}
                    {analysis.hasMessageColumn && <th className="px-3 py-2 font-semibold">Message</th>}
                  </tr>
                </thead>
                <tbody>
                  {analysis.preview.map((r) => (
                    <tr key={r.line} style={{ borderTop: `1px solid ${C.line}` }}>
                      <td className="px-3 py-1.5" style={{ color: C.faint }}>
                        {r.line}
                      </td>
                      <td className="px-3 py-1.5" style={{ color: C.ink2 }}>
                        {r.email}
                      </td>
                      <td className="px-3 py-1.5">{r.name ?? '—'}</td>
                      {analysis.hasSubjectColumn && <td className="max-w-[200px] truncate px-3 py-1.5">{r.subject ?? '—'}</td>}
                      {analysis.hasMessageColumn && <td className="max-w-[280px] truncate px-3 py-1.5">{r.message ?? '—'}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {analysis.valid > analysis.preview.length && (
                <p className="px-3 py-1.5" style={{ fontSize: 11.5, color: C.faint, borderTop: `1px solid ${C.line}` }}>
                  Showing the first {analysis.preview.length} of {analysis.valid.toLocaleString()} valid rows.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ConsentCheckbox({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5" style={{ background: C.blueTint, border: `1px solid ${C.blueBorder}` }}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2563EB]" />
      <span style={{ fontSize: 12.5, color: C.slate, lineHeight: 1.5 }}>
        I confirm everyone on this list agreed to receive emails from us (opt-in), and I will honour unsubscribe requests. Every email
        includes an unsubscribe link and unsubscribed or bounced addresses are never emailed again.
      </span>
    </label>
  );
}

export function StatsGrid({ stats }: { stats: Record<string, number> }) {
  const items: { k: string; label: string; color: string }[] = [
    { k: 'total', label: 'Recipients', color: C.ink },
    { k: 'queued', label: 'Queued', color: C.blue },
    { k: 'sent', label: 'Sent', color: C.green },
    { k: 'delivered', label: 'Delivered', color: C.green },
    { k: 'bounced', label: 'Bounced', color: C.red },
    { k: 'failed', label: 'Failed', color: C.red },
    { k: 'skipped', label: 'Skipped', color: C.amber },
    { k: 'cancelled', label: 'Cancelled', color: C.muted },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
      {items.map((i) => (
        <div key={i.k} className="rounded-xl bg-white px-3 py-2.5" style={{ border: `1px solid ${C.line2}` }}>
          <p style={{ fontSize: 11, color: C.faint }}>{i.label}</p>
          <p style={{ fontSize: 20, fontWeight: 700, color: (stats[i.k] ?? 0) > 0 ? i.color : C.ghost }}>{(stats[i.k] ?? 0).toLocaleString()}</p>
        </div>
      ))}
    </div>
  );
}

