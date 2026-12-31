import { env } from '../../config/env';
import { decrypt, encrypt } from '../../common/crypto';

/**
 * Personalised campaign email rendering. Templates use {{variable}} placeholders: {{name}}, {{first_name}},
 * {{email}}, {{unsubscribe_url}} and any CSV column (snake_case). Values are HTML-escaped; unknown
 * variables render as empty text; {{name | there}} provides a fallback.
 */
export interface RecipientVars {
  email: string;
  name?: string | null;
  fields?: Record<string, string> | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function variablesFor(r: RecipientVars, unsubscribeUrl: string): Record<string, string> {
  const name = (r.name ?? '').trim();
  return {
    ...(r.fields ?? {}),
    email: r.email,
    name,
    first_name: name.split(/\s+/)[0] ?? '',
    unsubscribe_url: unsubscribeUrl,
  };
}

/** Replaces {{var}} / {{var | fallback}} placeholders. */
export function fillTemplate(template: string, vars: Record<string, string>, escapeValues = false) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_m, key: string, fallback?: string) => {
    const value = vars[key.toLowerCase()] || fallback || '';
    return escapeValues ? esc(value) : value;
  });
}

/** Lists the placeholders a template uses, so the UI can warn about columns that are missing from the CSV. */
export function templateVariables(...templates: string[]) {
  const out = new Set<string>();
  for (const t of templates) for (const m of t.matchAll(/\{\{\s*([a-zA-Z0-9_]+)/g)) out.add(m[1].toLowerCase());
  return [...out];
}

/** Plain-text body → simple, accessible HTML (paragraphs, line breaks, linked URLs). */
function textToHtml(text: string) {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const html = esc(para).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" style="color:#2563EB">$1</a>').replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#1E293B">${html}</p>`;
    })
    .join('');
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** Renders one recipient's email, with the legally required footer (sender address and unsubscribe link). */
export function renderCampaignEmail(input: { subject: string; body: string; vars: Record<string, string>; unsubscribeUrl: string; senderName: string }): RenderedEmail {
  const subject = fillTemplate(input.subject, input.vars).replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  const body = fillTemplate(input.body, input.vars).trim();
  const address = env().COMPANY_ADDRESS || '';
  const footerText = [`You received this email from ${input.senderName}.`, address, `Unsubscribe: ${input.unsubscribeUrl}`].filter(Boolean).join('\n');
  const text = `${body}\n\n--\n${footerText}`;
  const html = `<!doctype html><html><body style="margin:0;background:#F4F6F8;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;padding:32px"><tr><td>
${textToHtml(body)}
</td></tr></table>
<p style="max-width:600px;margin:16px auto 0;font-size:12px;line-height:1.6;color:#94A3B8;text-align:center">
You received this email from ${esc(input.senderName)}.${address ? `<br>${esc(address)}` : ''}<br>
<a href="${esc(input.unsubscribeUrl)}" style="color:#64748B">Unsubscribe</a></p>
</td></tr></table></body></html>`;
  return { subject: subject || '(no subject)', text, html };
}

// ─── Unsubscribe tokens ─────────────────────────────────────────────────────
// Opaque and tamper-proof: the workspace and address are AES-256-GCM encrypted (ENCRYPTION_KEY), so links
// never expose the recipient's email in URLs or server logs, need no database lookup and never expire.

export function unsubscribeToken(workspaceId: string, email: string) {
  return encrypt(`u1:${workspaceId}:${email.toLowerCase()}`).slice(3); // drop the "v1." prefix
}

export function verifyUnsubscribeToken(token: string): { workspaceId: string; email: string } | null {
  try {
    const plain = decrypt(`v1.${token}`);
    const [version, workspaceId, ...rest] = plain.split(':');
    const email = rest.join(':');
    return version === 'u1' && workspaceId && email ? { workspaceId, email } : null;
  } catch {
    return null;
  }
}

export const unsubscribeUrl = (workspaceId: string, email: string) =>
  `${env().WEB_URL.replace(/\/$/, '')}/api/email/unsubscribe?t=${encodeURIComponent(unsubscribeToken(workspaceId, email))}`;
