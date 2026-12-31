import './setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeContactsCsv, isValidEmail, normalizeHeader, parseCsv, SAMPLE_CSV } from '../src/modules/email-marketing/csv';

describe('parseCsv', () => {
  it('handles quoted fields, escaped quotes, embedded commas and newlines', () => {
    const rows = parseCsv('email,message\r\na@x.com,"Hello, ""friend""\nsecond line"\r\n');
    assert.deepEqual(rows, [
      ['email', 'message'],
      ['a@x.com', 'Hello, "friend"\nsecond line'],
    ]);
  });
  it('detects semicolon-delimited files', () => {
    assert.deepEqual(parseCsv('email;name\na@x.com;Ann'), [
      ['email', 'name'],
      ['a@x.com', 'Ann'],
    ]);
  });
  it('strips a UTF-8 BOM', () => {
    assert.equal(parseCsv('\uFEFFemail\na@x.com')[0][0], 'email');
  });
});

describe('normalizeHeader / isValidEmail', () => {
  it('normalises header names to snake_case', () => {
    assert.equal(normalizeHeader(' First Name '), 'first_name');
    assert.equal(normalizeHeader('E-mail'), 'email');
  });
  it('accepts normal addresses and rejects malformed ones', () => {
    assert.ok(isValidEmail('person@example.com'));
    for (const bad of ['', 'no-at.example.com', 'a@b', 'a b@example.com', 'a@@example.com']) assert.equal(isValidEmail(bad), false, bad);
  });
});

describe('analyzeContactsCsv', () => {
  it('validates, de-duplicates (case-insensitive) and reads consent', () => {
    const a = analyzeContactsCsv(['email,name,subject,message,consent', 'A@x.com,Ann,Hi,Body,yes', 'a@x.com,Dup,,,', 'bad,Bob,,,', 'c@x.com,Cy,,,no'].join('\n'));
    assert.equal(a.totalRows, 4);
    assert.equal(a.rows.length, 2);
    assert.equal(a.rows[0].email, 'a@x.com');
    assert.equal(a.rows[0].consent, true);
    assert.equal(a.rows[1].consent, false);
    assert.equal(a.duplicates.length, 1);
    assert.equal(a.duplicates[0].line, 3);
    assert.equal(a.invalid.length, 1);
    assert.equal(a.invalid[0].line, 4);
  });
  it('requires an email column', () => {
    assert.throws(() => analyzeContactsCsv('name\nAnn'), /email/);
  });
  it('parses the downloadable sample without errors', () => {
    const a = analyzeContactsCsv(SAMPLE_CSV);
    assert.ok(a.rows.length > 0);
    assert.equal(a.invalid.length, 0);
    for (const col of ['email', 'name', 'subject', 'message']) assert.ok(a.columns.includes(col), col);
  });
});
