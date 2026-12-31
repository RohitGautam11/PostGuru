import { Injectable, Logger } from '@nestjs/common';
import { EmailCampaignRecipient } from '@prisma/client';
import { env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { EmailMarketingService, startOfUtcDay } from './email-marketing.service';
import { unsubscribeUrl } from './render';

const MAX_ATTEMPTS = 3;
/** A recipient claimed longer ago than this was interrupted mid-send (crash / timeout). */
const STALE_CLAIM_MS = 10 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Background delivery for email campaigns, run by the scheduler (internal cron or /api/cron/email).
 * Safe to run concurrently from several instances: recipients are claimed with FOR UPDATE SKIP LOCKED,
 * so each email is sent by exactly one worker. Respects the per-workspace daily limit and the provider
 * rate limit, retries transient SMTP failures with backoff, and never retries hard bounces.
 */
@Injectable()
export class EmailSenderService {
  private readonly logger = new Logger(EmailSenderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly marketing: EmailMarketingService,
  ) {}

  async processDue({ budgetMs = 45_000, batchSize = 50 } = {}) {
    const started = Date.now();
    if (!this.email.enabled) return { skipped: 'No email provider configured', sent: 0 };
    await this.recoverStale();

    // Scheduled campaigns whose time has come start sending.
    const now = new Date();
    const starting = await this.prisma.emailCampaign.findMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, select: { id: true } });
    for (const c of starting) {
      const { count } = await this.prisma.emailCampaign.updateMany({
        where: { id: c.id, status: 'SCHEDULED' },
        data: { status: 'SENDING', startedAt: now },
      });
      if (count) await this.prisma.emailEvent.create({ data: { campaignId: c.id, type: 'started' } });
    }

    const delay = Math.ceil(60_000 / env().EMAIL_RATE_PER_MINUTE);
    let sent = 0;
    let failed = 0;
    while (Date.now() - started < budgetMs) {
      const batch = await this.claim(batchSize);
      if (!batch.length) break;
      for (const r of batch) {
        if (Date.now() - started > budgetMs) {
          await this.release([r]);
          continue;
        }
        const outcome = await this.deliver(r);
        if (outcome === 'SENT') sent++;
        if (outcome === 'FAILED') failed++;
        if (outcome !== 'DEFERRED') await sleep(delay);
      }
    }
    const completed = await this.completeFinished();
    return { sent, failed, completed };
  }

  /** Claims up to `limit` due recipients of sending campaigns, atomically and without double-claiming. */
  private claim(limit: number) {
    return this.prisma.$queryRaw<EmailCampaignRecipient[]>`
      UPDATE "EmailCampaignRecipient" SET "status" = 'SENDING', "lockedAt" = NOW(), "updatedAt" = NOW()
      WHERE id IN (
        SELECT r.id FROM "EmailCampaignRecipient" r
        JOIN "EmailCampaign" c ON c.id = r."campaignId"
        WHERE r."status" = 'QUEUED' AND c."status" = 'SENDING'
          AND (r."nextAttemptAt" IS NULL OR r."nextAttemptAt" <= NOW())
        ORDER BY r."createdAt" ASC
        LIMIT ${limit}
        FOR UPDATE OF r SKIP LOCKED
      )
      RETURNING *`;
  }

  private release(rows: EmailCampaignRecipient[]) {
    return this.prisma.emailCampaignRecipient.updateMany({ where: { id: { in: rows.map((r) => r.id) }, status: 'SENDING' }, data: { status: 'QUEUED', lockedAt: null } });
  }

  private async deliver(r: EmailCampaignRecipient): Promise<'SENT' | 'FAILED' | 'SKIPPED' | 'DEFERRED'> {
    const campaign = await this.prisma.emailCampaign.findUnique({ where: { id: r.campaignId } });
    if (!campaign || campaign.status !== 'SENDING') {
      await this.prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: campaign?.status === 'CANCELLED' ? 'CANCELLED' : 'QUEUED', lockedAt: null } });
      return 'DEFERRED';
    }

    // Suppression is checked again at send time: someone may have unsubscribed after the campaign was queued.
    const [suppressed, contact] = await Promise.all([
      this.prisma.emailSuppression.findUnique({ where: { workspaceId_email: { workspaceId: r.workspaceId, email: r.email } } }),
      this.prisma.emailContact.findUnique({ where: { workspaceId_email: { workspaceId: r.workspaceId, email: r.email } }, select: { unsubscribedAt: true } }),
    ]);
    if (suppressed || contact?.unsubscribedAt) {
      await this.finish(r, 'SKIPPED', { error: `Suppressed (${suppressed?.reason ?? 'unsubscribe'})` }, 'skipped');
      return 'SKIPPED';
    }

    // Per-workspace daily sending limit.
    const sentToday = await this.prisma.emailCampaignRecipient.count({ where: { workspaceId: r.workspaceId, sentAt: { gte: startOfUtcDay() } } });
    if (sentToday >= env().EMAIL_DAILY_LIMIT) {
      const tomorrow = new Date(startOfUtcDay().getTime() + 86_400_000);
      await this.prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'QUEUED', lockedAt: null, nextAttemptAt: tomorrow } });
      await this.prisma.emailCampaign.update({
        where: { id: r.campaignId },
        data: { lastError: `Daily sending limit of ${env().EMAIL_DAILY_LIMIT} reached; sending continues after midnight UTC.` },
      });
      return 'DEFERRED';
    }

    const rendered = this.marketing.render(r.workspaceId, campaign, r);
    const unsubscribe = unsubscribeUrl(r.workspaceId, r.email);
    try {
      const info = await this.email.sendRaw({
        from: this.marketing.fromHeader(campaign.fromName),
        to: r.name ? { name: r.name.replace(/["\r\n]/g, ''), address: r.email } : r.email,
        replyTo: campaign.replyTo ?? undefined,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        headers: {
          // RFC 8058 one-click unsubscribe (required by Gmail / Yahoo for bulk senders).
          'List-Unsubscribe': `<${unsubscribe}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          'X-PostGuru-Campaign': campaign.id,
        },
      });
      const rejected = (info.rejected ?? []).map(String);
      if (rejected.length) {
        await this.finish(r, 'FAILED', { error: `Rejected by the mail server: ${String(info.response ?? '').slice(0, 300)}` }, 'failed');
        return 'FAILED';
      }
      await this.finish(r, 'SENT', { sentAt: new Date(), messageId: normalizeMessageId(info.messageId), error: null }, 'sent', String(info.response ?? '').slice(0, 200));
      return 'SENT';
    } catch (err) {
      const e = err as Error & { responseCode?: number; code?: string; response?: string };
      const message = (e.response || e.message || 'Unknown error').slice(0, 500);
      const hardBounce = e.responseCode && e.responseCode >= 550 && e.responseCode <= 553;
      const transient = !hardBounce && (!e.responseCode || (e.responseCode >= 400 && e.responseCode < 500) || /ETIMEDOUT|ECONNECTION|ECONNRESET|ESOCKET|EDNS/.test(e.code ?? ''));
      if (hardBounce) {
        await this.finish(r, 'BOUNCED', { bouncedAt: new Date(), error: message }, 'bounced', message);
        await this.marketing.suppress(r.workspaceId, r.email, 'bounce', message).catch(() => undefined);
        return 'FAILED';
      }
      if (transient && r.attempts + 1 < MAX_ATTEMPTS) {
        await this.prisma.emailCampaignRecipient.update({
          where: { id: r.id },
          data: { status: 'QUEUED', lockedAt: null, attempts: { increment: 1 }, error: message, nextAttemptAt: new Date(Date.now() + 2 ** (r.attempts + 1) * 60_000) },
        });
        await this.prisma.emailEvent.create({ data: { campaignId: r.campaignId, recipientId: r.id, type: 'deferred', detail: message } });
        return 'DEFERRED';
      }
      await this.finish(r, 'FAILED', { error: message }, 'failed', message);
      this.logger.warn(`Campaign ${r.campaignId}: sending to recipient ${r.id} failed: ${message}`);
      return 'FAILED';
    }
  }

  private async finish(
    r: EmailCampaignRecipient,
    status: 'SENT' | 'FAILED' | 'SKIPPED' | 'BOUNCED',
    data: Partial<Pick<EmailCampaignRecipient, 'sentAt' | 'messageId' | 'error' | 'bouncedAt'>>,
    event: string,
    detail?: string,
  ) {
    await this.prisma.$transaction([
      this.prisma.emailCampaignRecipient.update({ where: { id: r.id }, data: { ...data, status, lockedAt: null, attempts: { increment: 1 } } }),
      this.prisma.emailEvent.create({ data: { campaignId: r.campaignId, recipientId: r.id, type: event, detail: detail ?? data.error ?? null } }),
    ]);
  }

  /** Sending campaigns with nothing left to send are completed (SENT, or FAILED when nothing went out). */
  private async completeFinished() {
    const sending = await this.prisma.emailCampaign.findMany({ where: { status: 'SENDING' }, select: { id: true } });
    let completed = 0;
    for (const c of sending) {
      const open = await this.prisma.emailCampaignRecipient.count({ where: { campaignId: c.id, status: { in: ['QUEUED', 'SENDING'] } } });
      if (open) continue;
      const delivered = await this.prisma.emailCampaignRecipient.count({ where: { campaignId: c.id, status: { in: ['SENT', 'DELIVERED'] } } });
      const { count } = await this.prisma.emailCampaign.updateMany({
        where: { id: c.id, status: 'SENDING' },
        data: { status: delivered ? 'SENT' : 'FAILED', completedAt: new Date(), lastError: delivered ? null : 'No email could be delivered' },
      });
      if (count) {
        completed++;
        await this.prisma.emailEvent.create({ data: { campaignId: c.id, type: 'completed', detail: `${delivered} delivered to the mail server` } });
      }
    }
    return completed;
  }

  /** Recipients stuck in SENDING (worker crashed) are failed, not re-sent: the email may already have gone out. */
  private async recoverStale() {
    const stale = await this.prisma.emailCampaignRecipient.findMany({
      where: { status: 'SENDING', lockedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
      select: { id: true, campaignId: true },
      take: 500,
    });
    if (!stale.length) return;
    await this.prisma.emailCampaignRecipient.updateMany({
      where: { id: { in: stale.map((s) => s.id) } },
      data: { status: 'FAILED', lockedAt: null, error: 'Sending was interrupted. Use Retry if the recipient did not receive it.' },
    });
  }
}

const normalizeMessageId = (id?: string) => (id ? id.replace(/^<|>$/g, '').slice(0, 300) : null);
