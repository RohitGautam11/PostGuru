/**
 * CSV parsing and validation for email contact imports. RFC 4180: quoted fields, escaped quotes ("") and
 * line breaks inside quotes; also accepts a UTF-8 BOM, CRLF / LF line endings and ; or tab delimiters
 * (spreadsheet exports in many locales use semicolons).
 */

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_ROWS = 10_000;

/** Practical address check (RFC 5321 lengths, one @, a dotted domain, no spaces or control characters). */
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidEmail(email: string) {
  if (!email || email.length > 254) return false;
  const [local] = email.split('@');
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return EMAIL_RE.test(email);
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

function detectDelimiter(firstLine: string) {
  const counts = [',', ';', '\t'].map((d) => ({ d, n: splitLineCount(firstLine, d) }));
  counts.sort((a, b) => b.n - a.n);
  return counts[0].n > 0 ? counts[0].d : ',';
}

function splitLineCount(line: string, delimiter: string) {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === delimiter && !quoted) n++;
  }
  return n;
}

/** Parses CSV text into rows of string cells. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const firstLine = text.slice(0, Math.max(0, text.search(/\r?\n/)) || text.length);
  const delimiter = detectDelimiter(firstLine);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Canonical column names: email, name, subject, message; other headers become snake_case variables. */
export function normalizeHeader(h: string) {
  const k = h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (['email', 'e_mail', 'email_address', 'mail', 'emailaddress'].includes(k)) return 'email';
  if (['name', 'full_name', 'fullname', 'contact_name'].includes(k)) return 'name';
  if (['subject', 'email_subject', 'subject_line'].includes(k)) return 'subject';
  if (['message', 'body', 'email_body', 'content', 'text'].includes(k)) return 'message';
  return k || 'column';
}

export interface CsvContactRow {
  /** 1-based line number in the file (the header is line 1). */
  line: number;
  email: string;
  name: string | null;
  subject: string | null;
  message: string | null;
  consent: boolean | null;
  fields: Record<string, string>;
}

export interface CsvIssue {
  line: number;
  email: string;
  reason: string;
}

export interface CsvAnalysis {
  columns: string[];
  rows: CsvContactRow[];
  invalid: CsvIssue[];
  duplicates: CsvIssue[];
  totalRows: number;
}

const YES = new Set(['yes', 'y', 'true', '1', 'opt-in', 'optin', 'subscribed', 'granted']);
const NO = new Set(['no', 'n', 'false', '0', 'opt-out', 'optout', 'unsubscribed', 'denied']);

/** Parses and validates a contacts CSV: one valid row per unique email; invalid and duplicate rows reported. */
export function analyzeContactsCsv(input: string): CsvAnalysis {
  const table = parseCsv(input);
  if (!table.length) throw new CsvError('The file is empty.');
  const columns = table[0].map(normalizeHeader);
  if (!columns.includes('email')) throw new CsvError('The CSV needs an "email" column. Download the sample template to see the format.');
  const dataRows = table.slice(1);
  if (dataRows.length > MAX_CSV_ROWS) throw new CsvError(`The CSV has ${dataRows.length.toLocaleString()} rows; the limit is ${MAX_CSV_ROWS.toLocaleString()} per import.`);

  const rows: CsvContactRow[] = [];
  const invalid: CsvIssue[] = [];
  const duplicates: CsvIssue[] = [];
  const seen = new Map<string, number>();
  dataRows.forEach((cells, i) => {
    const line = i + 2;
    const record: Record<string, string> = {};
    columns.forEach((c, j) => {
      if (!(c in record) || !record[c]) record[c] = (cells[j] ?? '').trim();
    });
    const email = normalizeEmail(record.email ?? '');
    if (!email) return invalid.push({ line, email: '', reason: 'Missing email address' });
    if (!isValidEmail(email)) return invalid.push({ line, email, reason: 'Not a valid email address' });
    if (seen.has(email)) return duplicates.push({ line, email, reason: `Duplicate of line ${seen.get(email)}` });
    seen.set(email, line);
    const consentRaw = (record.consent ?? record.opt_in ?? record.subscribed ?? '').toLowerCase();
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(record)) {
      if (!['email', 'name', 'subject', 'message', 'consent'].includes(k) && v) fields[k] = v.slice(0, 500);
    }
    rows.push({
      line,
      email,
      name: record.name ? record.name.slice(0, 200) : null,
      subject: record.subject ? record.subject.slice(0, 250) : null,
      message: record.message ? record.message.slice(0, 50_000) : null,
      consent: YES.has(consentRaw) ? true : NO.has(consentRaw) ? false : null,
      fields,
    });
  });
  return { columns, rows, invalid, duplicates, totalRows: dataRows.length };
}

export class CsvError extends Error {}

export const SAMPLE_CSV = [
  'email,name,subject,message',
  'priya@example.com,Priya Sharma,"Hi {{name}}, your early access is ready","Hi {{name}},\n\nThanks for signing up. Your account is ready.\n\nThe team"',
  'alex@example.com,Alex Kim,,',
  '',
].join('\r\n');
