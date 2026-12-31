import { Prisma, PrismaClient } from '@prisma/client';
import { env } from '../config/env';

/**
 * Founding-member offer: the first FOUNDING_SLOTS people (unique emails) who either send the Contact
 * form or create an account get FOUNDING_TRIAL_MONTHS of the full product free, in return for feedback.
 *
 * A slot is claimed once per email. Someone who claims a slot on the Contact page and signs up later
 * with the same email gets the extended trial on the new workspace, counted from the sign-up date.
 */

type Db = Pick<PrismaClient, 'foundingMember' | 'workspace' | 'membership'>;

export interface FoundingStatus {
  enabled: boolean;
  slots: number;
  claimed: number;
  remaining: number;
  months: number;
}

export interface ClaimResult {
  claimed: boolean;
  slot: number | null;
  months: number;
  trialEndsAt: Date | null;
  /** True when this email already held a slot before this call. */
  existing: boolean;
}

/** Adds whole calendar months (Jan 31 + 1 month = last day of Feb). */
export function addMonths(from: Date, months: number): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export async function foundingStatus(db: Db): Promise<FoundingStatus> {
  const { FOUNDING_SLOTS: slots, FOUNDING_TRIAL_MONTHS: months } = env();
  const claimed = slots > 0 ? await db.foundingMember.count() : 0;
  return { enabled: slots > 0, slots, claimed, remaining: Math.max(0, slots - claimed), months };
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Gives a Free workspace the founding trial (never shortens an existing one, never touches paid plans). */
async function applyTrial(db: Db, workspaceId: string, months: number, now: Date): Promise<Date | null> {
  const ws = await db.workspace.findUnique({ where: { id: workspaceId }, select: { plan: true, trialEndsOverride: true } });
  if (!ws || ws.plan !== 'FREE') return null;
  const ends = addMonths(now, months);
  if (ws.trialEndsOverride && ws.trialEndsOverride >= ends) return ws.trialEndsOverride;
  await db.workspace.update({ where: { id: workspaceId }, data: { trialEndsOverride: ends, foundingMember: true } });
  return ends;
}

/** The workspace a person owns, for applying the offer when they already have an account. */
async function ownedWorkspace(db: Db, email: string): Promise<{ userId: string; workspaceId: string } | null> {
  const m = await db.membership.findFirst({
    where: { role: 'OWNER', user: { email } },
    orderBy: { createdAt: 'asc' },
    select: { userId: true, workspaceId: true },
  });
  return m ? { userId: m.userId, workspaceId: m.workspaceId } : null;
}

export async function claimFoundingSlot(
  db: Db,
  input: { email: string; name: string; source: 'CONTACT' | 'SIGNUP'; userId?: string; workspaceId?: string },
  now = new Date(),
): Promise<ClaimResult> {
  const { FOUNDING_SLOTS: slots, FOUNDING_TRIAL_MONTHS: months } = env();
  const email = input.email.trim().toLowerCase();
  const none: ClaimResult = { claimed: false, slot: null, months, trialEndsAt: null, existing: false };
  if (slots <= 0 || !email) return none;

  // From the Contact page, an existing account gets the offer on the workspace it owns.
  const target = input.workspaceId ? { userId: input.userId ?? null, workspaceId: input.workspaceId } : await ownedWorkspace(db, email);

  const existing = await db.foundingMember.findUnique({ where: { email } });
  if (existing) {
    let trialEndsAt: Date | null = null;
    if (target && !existing.workspaceId) {
      await db.foundingMember.update({ where: { id: existing.id }, data: { workspaceId: target.workspaceId, userId: target.userId } });
      trialEndsAt = await applyTrial(db, target.workspaceId, existing.trialMonths, now);
    }
    return { claimed: true, slot: existing.slot, months: existing.trialMonths, trialEndsAt, existing: true };
  }

  // Slot numbers are unique, so two people racing for the last slot cannot both get it: the loser retries and sees it is gone.
  for (let attempt = 0; attempt < 5; attempt++) {
    const taken = await db.foundingMember.count();
    if (taken >= slots) return none;
    const last = (await db.foundingMember.aggregate({ _max: { slot: true } }))._max.slot ?? 0;
    try {
      const row = await db.foundingMember.create({
        data: { email, name: input.name.trim().slice(0, 120) || email, slot: last + 1, source: input.source, userId: target?.userId ?? null, workspaceId: target?.workspaceId ?? null, trialMonths: months },
      });
      const trialEndsAt = target ? await applyTrial(db, target.workspaceId, months, now) : null;
      return { claimed: true, slot: row.slot, months, trialEndsAt, existing: false };
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Same email claimed concurrently → return that slot; slot number taken → try the next one.
      const again = await db.foundingMember.findUnique({ where: { email } });
      if (again) return { claimed: true, slot: again.slot, months: again.trialMonths, trialEndsAt: null, existing: true };
    }
  }
  return none;
}
