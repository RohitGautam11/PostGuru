import './setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fillTemplate, renderCampaignEmail, templateVariables, unsubscribeToken, unsubscribeUrl, variablesFor, verifyUnsubscribeToken } from '../src/modules/email-marketing/render';

describe('templates', () => {
  it('fills variables, applies fallbacks and leaves unknown ones empty', () => {
    const vars = { name: 'Ann', email: 'a@x.com' };
    assert.equal(fillTemplate('Hi {{name}}', vars), 'Hi Ann');
    assert.equal(fillTemplate('Hi {{ nickname | there }}', vars), 'Hi there');
    assert.equal(fillTemplate('[{{unknown}}]', vars), '[]');
  });
  it('lists the variables a template uses', () => {
    assert.deepEqual(templateVariables('Hi {{name}}', '{{city | here}} {{name}}').sort(), ['city', 'name']);
  });
  it('builds per-recipient variables from CSV fields', () => {
    const v = variablesFor({ email: 'a@x.com', name: 'Ann Lee', fields: { city: 'Pune' } }, 'https://u');
    assert.equal(v.first_name, 'Ann');
    assert.equal(v.city, 'Pune');
    assert.equal(v.unsubscribe_url, 'https://u');
  });
});

describe('renderCampaignEmail', () => {
  it('escapes recipient data in HTML and always adds an unsubscribe link', () => {
    const r = renderCampaignEmail({
      subject: 'Hi {{name}}\r\nBcc: evil@x.com',
      body: 'Hello {{name}}',
      vars: { name: '<script>alert(1)</script>' },
      unsubscribeUrl: 'https://app.example.test/api/email/unsubscribe?t=abc',
      senderName: 'Brand',
    });
    assert.ok(!r.html.includes('<script>'), 'HTML must be escaped');
    assert.ok(!/[\r\n]/.test(r.subject), 'subject must not contain header line breaks');
    assert.ok(r.html.includes('unsubscribe?t=abc'));
    assert.ok(r.text.includes('Unsubscribe: https://app.example.test/api/email/unsubscribe?t=abc'));
  });
});

describe('unsubscribe tokens', () => {
  it('round-trips and does not reveal the email address', () => {
    const t = unsubscribeToken('ws_1', 'Person@Example.com');
    assert.ok(!t.toLowerCase().includes('person'));
    assert.deepEqual(verifyUnsubscribeToken(t), { workspaceId: 'ws_1', email: 'person@example.com' });
    assert.ok(unsubscribeUrl('ws_1', 'a@x.com').startsWith('https://app.example.test/api/email/unsubscribe?t='));
  });
  it('rejects tampered tokens', () => {
    const t = unsubscribeToken('ws_1', 'a@x.com');
    const tampered = t.slice(0, -2) + (t.endsWith('A') ? 'BB' : 'AA');
    assert.equal(verifyUnsubscribeToken(tampered), null);
    assert.equal(verifyUnsubscribeToken('garbage'), null);
  });
});
