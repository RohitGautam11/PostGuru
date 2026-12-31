import './setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { messageKey } from '../src/modules/social/sync.service';

describe('messageKey (PG-18)', () => {
  const base = { direction: 'IN', sentAt: new Date('2026-01-01T00:00:00Z'), text: 'hi', senderName: 'Ann' };
  it('uses the platform id when present', () => {
    assert.equal(messageKey({ ...base, externalId: 'm_123' }), 'm_123');
  });
  it('derives a stable key for id-less messages, distinct per content', () => {
    const a = messageKey(base);
    assert.match(a, /^gen:[0-9a-f]{16,}/);
    assert.equal(messageKey({ ...base }), a);
    assert.notEqual(messageKey({ ...base, text: 'hello' }), a);
  });
});
