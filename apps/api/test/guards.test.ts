import './setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isApiKeyBlockedPath, normalizeRoutePath } from '../src/common/guards';

describe('API key route blocking (PG-01)', () => {
  it('normalises encoded, doubled and trailing slashes and case', () => {
    assert.equal(normalizeRoutePath('/api//Users/me/%70assword/'), '/api/users/me/password');
  });
  it('blocks sensitive routes however they are spelled', () => {
    for (const p of ['/api/billing/checkout', '/api/BILLING', '/api//workspace/api-keys', '/api/users/me/password/', '/api/users/me/%64elete', '/api/admin', '/api/auth/logout', '/api/users/me/2fa/disable']) {
      assert.ok(isApiKeyBlockedPath(p), p);
    }
  });
  it('allows normal automation routes', () => {
    for (const p of ['/api/posts', '/api/auth/me', '/api/media/upload-url', '/api/inbox/threads', '/api/administrator-notes']) {
      assert.equal(isApiKeyBlockedPath(p), false, p);
    }
  });
});
