import { Injectable, Logger } from '@nestjs/common';
import { SocialAccount } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AccountsService } from './accounts.service';
import { AccountContext, RemoteComment, RemoteConversation, SocialProvider } from './provider.types';
import { classifySentiment } from './sentiment';
import { createHash } from 'crypto';

const SYNC_CONCURRENCY = 3;

/** Stable message key: the provider id, or a hash of what identifies the message when the id is missing. */
export function messageKey(m: { externalId?: string | null; direction: string; sentAt: Date; text: string; senderName?: string | null }) {
  if (m.externalId) return m.externalId;
  const digest = createHash('sha256').update([m.direction, m.sentAt.toISOString(), m.senderName ?? '', m.text].join('\u0000')).digest('hex');
  return `gen:${digest.slice(0, 40)}`;
}

/** Runs fn over items with at most `limit` in flight, preserving order of results. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface SyncOptions {
  comments?: boolean;
  inbox?: boolean;
  metrics?: boolean;
}

export interface SyncResult {
  accountId: string;
  newComments: number;
  newMessages: number;
  errors: string[];
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly notifications: NotificationsService,
  ) {}

  async syncWorkspace(workspaceId: string, opts: SyncOptions = { comments: true, inbox: true, metrics: true }) {
    const accounts = await this.prisma.socialAccount.findMany({ where: { workspaceId, status: { not: 'EXPIRED' } } });
    // Bounded concurrency (audit PG-37): accounts sync in parallel, but only a few at a time so provider
    // rate limits and the database connection pool are respected.
    return mapWithConcurrency(accounts, SYNC_CONCURRENCY, (account) => this.syncAccount(account, opts));
  }

  async syncAccount(account: SocialAccount, opts: SyncOptions = { comments: true, inbox: true, metrics: true }): Promise<SyncResult> {
    const result: SyncResult = { accountId: account.id, newComments: 0, newMessages: 0, errors: [] };

    await this.accounts
      .withProvider(account, async (ctx, provider) => {
        if (opts.comments && provider.fetchComments) {
          try {
            const known = await this.prisma.postTarget.findMany({
              where: { socialAccountId: account.id, status: 'PUBLISHED', externalId: { not: null } },
              orderBy: { publishedAt: 'desc' },
              take: 20,
              select: { externalId: true },
            });
            const remote = await provider.fetchComments(ctx, known.map((k) => k.externalId!));
            result.newComments = await this.storeComments(account, remote);
          } catch (err) {
            result.errors.push(`comments: ${(err as Error).message}`);
          }
        }

        if (opts.inbox && provider.fetchConversations) {
          try {
            const remote = await provider.fetchConversations(ctx);
            result.newMessages = await this.storeConversations(account, remote);
          } catch (err) {
            result.errors.push(`inbox: ${(err as Error).message}`);
          }
        }

        if (opts.metrics) {
          try {
            await this.storeMetrics(account, ctx, provider);
          } catch (err) {
            result.errors.push(`metrics: ${(err as Error).message}`);
          }
        }
      })
      .catch((err) => result.errors.push((err as Error).message));

    // Durable sync outcome (audit PG-26): the Connect page shows it and offers a retry.
    const attempted = Number(Boolean(opts.comments)) + Number(Boolean(opts.inbox)) + Number(Boolean(opts.metrics));
    const syncStatus = !result.errors.length ? 'OK' : result.errors.length >= attempted ? 'FAILED' : 'PARTIAL';
    await this.prisma.socialAccount.update({
      where: { id: account.id },
      data: { lastSyncedAt: new Date(), lastSyncStatus: syncStatus, lastSyncError: result.errors.length ? result.errors.join('; ').slice(0, 1000) : null },
    });

    if (result.newMessages > 0) {
      await this.notifications.notifyWorkspace(account.workspaceId, 'newMessages', {
        title: `${result.newMessages} new message${result.newMessages > 1 ? 's' : ''} on ${account.name}`,
        link: '/inbox',
      });
    }
    if (result.newComments > 0) {
      await this.notifications.notifyWorkspace(account.workspaceId, 'newComments', {
        title: `${result.newComments} new comment${result.newComments > 1 ? 's' : ''} on ${account.name}`,
        link: '/inbox?filter=comments',
      });
    }
    if (result.errors.length) this.logger.warn(`Sync ${account.id}: ${result.errors.join('; ')}`);
    return result;
  }

  private async storeComments(account: SocialAccount, remote: RemoteComment[]): Promise<number> {
    if (!remote.length) return 0;
    // Batched writes (audit PG-38): one query to read what we have, one createMany for new comments and
    // updates only for comments whose text, likes or visibility actually changed.
    const unique = [...new Map(remote.map((c) => [c.externalId, c])).values()];
    const existing = await this.prisma.comment.findMany({
      where: { socialAccountId: account.id, externalId: { in: unique.map((c) => c.externalId) } },
      select: { id: true, externalId: true, text: true, likeCount: true, hidden: true, postPreview: true },
    });
    const known = new Map(existing.map((e) => [e.externalId, e]));
    const created = unique.filter((c) => !known.has(c.externalId));
    const fresh = created.filter((c) => !c.isOwn).length;

    if (created.length) {
      await this.prisma.comment.createMany({
        skipDuplicates: true,
        data: created.map((c) => ({
          workspaceId: account.workspaceId,
          socialAccountId: account.id,
          externalId: c.externalId,
          externalPostId: c.externalPostId,
          parentExternalId: c.parentExternalId ?? null,
          postPermalink: c.postPermalink ?? null,
          postPreview: c.postPreview ?? null,
          authorExternalId: c.authorExternalId ?? null,
          authorName: c.authorName,
          authorHandle: c.authorHandle ?? null,
          authorAvatar: c.authorAvatar ?? null,
          text: c.text,
          likeCount: c.likeCount ?? 0,
          hidden: Boolean(c.hidden),
          isOwn: Boolean(c.isOwn),
          status: c.isOwn ? 'REVIEWED' : c.hidden ? 'HIDDEN' : 'NEW',
          sentiment: classifySentiment(c.text),
          postedAt: c.postedAt,
        })),
      });
    }
    const changed = unique.filter((c) => {
      const e = known.get(c.externalId);
      return e && (e.text !== c.text || e.likeCount !== (c.likeCount ?? 0) || e.hidden !== Boolean(c.hidden) || (c.postPreview && e.postPreview !== c.postPreview));
    });
    if (changed.length) {
      await this.prisma.$transaction(
        changed.map((c) =>
          this.prisma.comment.update({
            where: { id: known.get(c.externalId)!.id },
            data: { text: c.text, likeCount: c.likeCount ?? 0, hidden: Boolean(c.hidden), postPreview: c.postPreview ?? undefined },
          }),
        ),
      );
    }

    // A comment that we've replied to (from any tool) counts as handled.
    const repliedParents = remote.filter((c) => c.isOwn && c.parentExternalId).map((c) => c.parentExternalId!);
    if (repliedParents.length) {
      await this.prisma.comment.updateMany({
        where: { socialAccountId: account.id, externalId: { in: repliedParents }, status: { in: ['NEW', 'REVIEWED'] } },
        data: { status: 'REPLIED' },
      });
    }
    return fresh;
  }

  private async storeConversations(account: SocialAccount, remote: RemoteConversation[]): Promise<number> {
    let fresh = 0;
    for (const conv of remote) {
      const record = await this.prisma.conversation.upsert({
        where: { socialAccountId_externalId: { socialAccountId: account.id, externalId: conv.externalId } },
        create: {
          workspaceId: account.workspaceId,
          socialAccountId: account.id,
          externalId: conv.externalId,
          participantExternalId: conv.participantExternalId ?? null,
          participantName: conv.participantName,
          participantHandle: conv.participantHandle ?? null,
          participantAvatar: conv.participantAvatar ?? null,
          lastMessageAt: conv.lastMessageAt,
          lastMessagePreview: conv.snippet?.slice(0, 200) ?? null,
          unreadCount: 0,
        },
        update: {
          participantName: conv.participantName,
          participantHandle: conv.participantHandle ?? undefined,
          participantAvatar: conv.participantAvatar ?? undefined,
          participantExternalId: conv.participantExternalId ?? undefined,
          lastMessageAt: conv.lastMessageAt,
          lastMessagePreview: conv.snippet?.slice(0, 200) ?? undefined,
        },
      });

      // Every message gets a stable key (audit PG-18): the provider's id, or a deterministic hash when a
      // provider omits it, so re-syncing never inserts the same message twice or inflates unread counts.
      const keyed = conv.messages.map((m) => ({ ...m, key: messageKey(m) }));
      const known = new Set(
        (
          await this.prisma.message.findMany({
            where: { conversationId: record.id, externalId: { in: keyed.map((m) => m.key) } },
            select: { externalId: true },
          })
        ).map((m) => m.externalId),
      );
      let newMessages = keyed.filter((m) => !known.has(m.key));
      // Replies we sent whose platform id was unknown at send time are stored as "local:"; when sync brings
      // the same message back with its real id, adopt that id instead of inserting a duplicate.
      const pendingOwn = newMessages.some((m) => m.direction === 'OUTBOUND')
        ? await this.prisma.message.findMany({
            where: { conversationId: record.id, direction: 'OUTBOUND', externalId: { startsWith: 'local:' } },
            select: { id: true, text: true, sentAt: true },
          })
        : [];
      if (pendingOwn.length) {
        const adopted = new Set<string>();
        for (const m of newMessages.filter((x) => x.direction === 'OUTBOUND')) {
          const match = pendingOwn.find((p) => !adopted.has(p.id) && p.text.trim() === m.text.trim() && Math.abs(p.sentAt.getTime() - m.sentAt.getTime()) < 15 * 60_000);
          if (!match) continue;
          adopted.add(match.id);
          await this.prisma.message.update({ where: { id: match.id }, data: { externalId: m.key, sentAt: m.sentAt } });
          newMessages = newMessages.filter((x) => x !== m);
        }
      }
      if (newMessages.length) {
        await this.prisma.message.createMany({
          data: newMessages.map((m) => ({
            conversationId: record.id,
            externalId: m.key,
            direction: m.direction,
            text: m.text,
            senderName: m.senderName ?? null,
            attachments: m.attachments?.length ? m.attachments : undefined,
            sentAt: m.sentAt,
          })),
          skipDuplicates: true,
        });
      }
      const inbound = newMessages.filter((m) => m.direction === 'INBOUND').length;
      if (inbound) {
        fresh += inbound;
        await this.prisma.conversation.update({
          where: { id: record.id },
          data: { unreadCount: { increment: inbound }, status: 'OPEN' },
        });
      }
    }
    return fresh;
  }

  private async storeMetrics(account: SocialAccount, ctx: AccountContext, provider: SocialProvider) {
    if (provider.fetchAccountMetrics) {
      const m = await provider.fetchAccountMetrics(ctx);
      const today = new Date(new Date().toISOString().slice(0, 10));
      const followers = m.followers ?? account.followers ?? 0;
      await this.prisma.accountMetric.upsert({
        where: { socialAccountId_date: { socialAccountId: account.id, date: today } },
        create: {
          socialAccountId: account.id,
          date: today,
          followers,
          impressions: m.impressions ?? 0,
          reach: m.reach ?? 0,
          engagement: m.engagement ?? 0,
        },
        update: { followers, impressions: m.impressions ?? 0, reach: m.reach ?? 0, engagement: m.engagement ?? 0 },
      });
      await this.prisma.socialAccount.update({ where: { id: account.id }, data: { followers } });
    }

    if (provider.fetchPostMetrics) {
      const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      const targets = await this.prisma.postTarget.findMany({
        where: { socialAccountId: account.id, status: 'PUBLISHED', externalId: { not: null }, publishedAt: { gte: since } },
        orderBy: { publishedAt: 'desc' },
        take: 20,
      });
      for (const t of targets) {
        const pm = await provider.fetchPostMetrics(ctx, t.externalId!).catch(() => null);
        if (!pm) continue;
        await this.prisma.postTarget.update({
          where: { id: t.id },
          data: {
            likes: pm.likes ?? t.likes,
            comments: pm.comments ?? t.comments,
            shares: pm.shares ?? t.shares,
            impressions: pm.impressions ?? t.impressions,
          },
        });
      }
    }
  }
}
