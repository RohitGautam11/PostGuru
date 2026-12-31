import './setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prisma } from '@prisma/client';

// env() is read lazily, so these apply to every call below.
process.env.FOUNDING_SLOTS = '3';
process.env.FOUNDING_TRIAL_MONTHS = '6';

import { addMonths, claimFoundingSlot, foundingStatus } from '../src/common/founding';
import { onTrial, trialEndsAt } from '../src/common/plans';

interface Member {
  id: string;
  email: string;
  name: string;
  slot: number;
  source: string;
  userId: string | null;
  workspaceId: string | null;
  trialMonths: number;
}
interface Ws {
  id: string;
  plan: 'FREE' | 'CREATOR' | 'PRO' | 'BUSINESS';
  trialEndsOverride: Date | null;
  foundingMember: boolean;
  ownerEmail?: string;
  ownerId?: string;
}

/** Just enough of Prisma for the founding helpers, with the same unique constraints as the schema. */
function fakeDb(workspaces: Ws[] = []) {
  const members: Member[] = [];
  const unique = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
  const db = {
    foundingMember: {
      count: async () => members.length,
      aggregate: async () => ({ _max: { slot: members.length ? Math.max(...members.map((m) => m.slot)) : null } }),
      findUnique: async ({ where }: any) => members.find((m) => m.email === where.email) ?? null,
      create: async ({ data }: any) => {
        if (members.some((m) => m.email === data.email || m.slot === data.slot)) throw unique();
        const row = { id: `fm${members.length + 1}`, ...data };
        members.push(row);
        return row;
      },
      update: async ({ where, data }: any) => Object.assign(members.find((m) => m.id === where.id)!, data),
    },
    workspace: {
      findUnique: async ({ where }: any) => workspaces.find((w) => w.id === where.id) ?? null,
      update: async ({ where, data }: any) => Object.assign(workspaces.find((w) => w.id === where.id)!, data),
    },
    membership: {
      findFirst: async ({ where }: any) => {
        const w = workspaces.find((x) => x.ownerEmail === where.user.email);
        return w ? { userId: w.ownerId!, workspaceId: w.id } : null;
      },
    },
  };
  return { db: db as any, members, workspaces };
}

const NOW = new Date('2027-01-15T10:00:00Z');

describe('Founding-member offer', () => {
  it('adds calendar months without overflowing short months', () => {
    assert.equal(addMonths(new Date('2027-01-31T00:00:00Z'), 1).toISOString().slice(0, 10), '2027-02-28');
    assert.equal(addMonths(new Date('2027-01-15T00:00:00Z'), 6).toISOString().slice(0, 10), '2027-07-15');
  });

  it('gives the first N unique emails a slot, then stops', async () => {
    const { db } = fakeDb();
    for (const [i, e] of ['a@x.io', 'b@x.io', 'c@x.io'].entries()) {
      const r = await claimFoundingSlot(db, { email: e, name: e, source: 'CONTACT' }, NOW);
      assert.equal(r.claimed, true);
      assert.equal(r.slot, i + 1);
      assert.equal(r.months, 6);
    }
    const late = await claimFoundingSlot(db, { email: 'd@x.io', name: 'd', source: 'CONTACT' }, NOW);
    assert.equal(late.claimed, false);
    assert.deepEqual(await foundingStatus(db), { enabled: true, slots: 3, claimed: 3, remaining: 0, months: 6 });
  });

  it('does not use a second slot for the same email (case-insensitive)', async () => {
    const { db, members } = fakeDb();
    await claimFoundingSlot(db, { email: 'Sam@X.io', name: 'Sam', source: 'CONTACT' }, NOW);
    const again = await claimFoundingSlot(db, { email: ' sam@x.io ', name: 'Sam', source: 'CONTACT' }, NOW);
    assert.equal(again.existing, true);
    assert.equal(again.slot, 1);
    assert.equal(members.length, 1);
  });

  it('applies the trial to a new workspace at sign-up', async () => {
    const { db, workspaces } = fakeDb([{ id: 'w1', plan: 'FREE', trialEndsOverride: null, foundingMember: false }]);
    const r = await claimFoundingSlot(db, { email: 'n@x.io', name: 'N', source: 'SIGNUP', userId: 'u1', workspaceId: 'w1' }, NOW);
    assert.equal(r.trialEndsAt?.toISOString().slice(0, 10), '2027-07-15');
    assert.equal(workspaces[0].foundingMember, true);
  });

  it('honours a slot reserved on the Contact page when that email signs up later', async () => {
    const { db, workspaces, members } = fakeDb([{ id: 'w2', plan: 'FREE', trialEndsOverride: null, foundingMember: false }]);
    await claimFoundingSlot(db, { email: 'later@x.io', name: 'L', source: 'CONTACT' }, NOW);
    assert.equal(members[0].workspaceId, null);
    const signup = await claimFoundingSlot(db, { email: 'later@x.io', name: 'L', source: 'SIGNUP', userId: 'u2', workspaceId: 'w2' }, new Date('2027-02-01T00:00:00Z'));
    assert.equal(signup.slot, 1);
    assert.equal(members[0].workspaceId, 'w2');
    assert.equal(workspaces[0].trialEndsOverride?.toISOString().slice(0, 10), '2027-08-01');
  });

  it('applies to the workspace an existing user owns when they use the Contact form', async () => {
    const { db, workspaces } = fakeDb([{ id: 'w3', plan: 'FREE', trialEndsOverride: null, foundingMember: false, ownerEmail: 'own@x.io', ownerId: 'u3' }]);
    const r = await claimFoundingSlot(db, { email: 'own@x.io', name: 'O', source: 'CONTACT' }, NOW);
    assert.ok(r.trialEndsAt);
    assert.equal(workspaces[0].foundingMember, true);
  });

  it('never changes a paid workspace', async () => {
    const { db, workspaces } = fakeDb([{ id: 'w4', plan: 'PRO', trialEndsOverride: null, foundingMember: false }]);
    const r = await claimFoundingSlot(db, { email: 'paid@x.io', name: 'P', source: 'SIGNUP', workspaceId: 'w4' }, NOW);
    assert.equal(r.claimed, true);
    assert.equal(r.trialEndsAt, null);
    assert.equal(workspaces[0].trialEndsOverride, null);
  });

  it('extends the trial window used by plan limits', () => {
    const createdAt = new Date(Date.now() - 30 * 86400_000);
    const standard = { plan: 'FREE' as const, createdAt, trialEndsOverride: null };
    assert.equal(onTrial(standard), false);
    const founder = { ...standard, trialEndsOverride: addMonths(createdAt, 3) };
    assert.equal(onTrial(founder), true);
    assert.equal(trialEndsAt(founder).getTime(), founder.trialEndsOverride.getTime());
    // An override shorter than the standard trial never cuts it short.
    const short = { plan: 'FREE' as const, createdAt: new Date(), trialEndsOverride: new Date() };
    assert.ok(trialEndsAt(short).getTime() > Date.now() + 13 * 86400_000);
  });
});
