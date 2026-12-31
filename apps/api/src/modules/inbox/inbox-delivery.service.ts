import { Injectable, Logger } from '@nestjs/common';
import { Comment, Prisma, Provider, SocialAccount } from '@prisma/client';
import { AuthUser } from '../../common/decorators';
import { ProviderError } from '../../common/http';
import { limitsFor } from '../../common/plans';
import { PrismaService } from '../../prisma/prisma.service';
import { ProviderRegistry } from '../social/provider.registry';
import { AccountsService } from '../social/accounts.service';
import { classifySentiment } from '../social/sentiment';

export type DeliveryStatus = 'SENT' | 'FAILED' | 'UNSUPPORTED' | 'PENDING';

export interface DeliveryResult {
  threadId: string;
  deliveryId: string | null;
  provider: Provider | null;
  account: { id: string; name: string } | null;
  status: DeliveryStatus;
  error: string | null;
  /** True when this request repeated an earlier one (same request key) and nothing was sent again. */
  duplicate: boolean;
}

/** What each platform's API lets PostGuru do from the inbox (audit PG-23). */
export interface ProviderCapabilities {
  provider: Provider;
  displayName: string;
  readComments: boolean;
  replyToComments: boolean;
  hideComments: boolean;
  deleteComments: boolean;
  readMessages: boolean;
  sendMessages: boolean;
  /** Human explanation shown in the UI when an action is unavailable. */
  notes: string[];
}

/** Platform rules that the provider adapters cannot express themselves. */
const PROVIDER_NOTES: Partial<Record<Provider, string[]>> = {
  INSTAGRAM: ['Direct messages can be answered within 24 hours of the customer’s last message (Meta messaging window).'],
  FACEBOOK: ['Page messages can be answered within 24 hours of the customer’s last message (Meta messaging window).'],
  X: ['Direct messages require the X API Pro tier; replies are posted as public replies.'],
  LINKEDIN: ['LinkedIn’s API does not expose member direct messages.'],
  YOUTUBE: ['YouTube has no direct messages; comment replies are public.'],
  TIKTOK: ['TikTok’s public API does not allow reading or replying to comments or messages.'],
  PINTEREST: ['Pinterest’s API does not expose comments or messages.'],
  THREADS: ['Threads has no direct-message API; replies are public.'],
};

const MAX_ATTEMPTS = 3;

type Target =
  | { kind: 'dm'; account: SocialAccount; conversation: { id: string; externalId: string; participantExternalId: string | null } }
  | { kind: 'comment'; account: SocialAccount; comment: Comment };

class DeliveryRefused extends Error {
  constructor(
    message: string,
    readonly status: Exclude<DeliveryStatus, 'SENT' | 'PENDING'>,
  ) {
    super(message);
  }
}

/**
 * Sends inbox replies and direct messages through the connected platform APIs. Every attempt is recorded in
 * InboxDelivery (the per-platform delivery log), requests carrying the same key are never sent twice, and
 * actions a platform does not support are reported as UNSUPPORTED — never as a fake success.
 */
@Injectable()
export class InboxDeliveryService {
  private readonly logger = new Logger(InboxDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly registry: ProviderRegistry,
  ) {}

  capabilitiesFor(provider: Provider): ProviderCapabilities {
    const p = this.registry.get(provider);
    return {
      provider,
      displayName: p.displayName,
      readComments: typeof p.fetchComments === 'function',
      replyToComments: typeof p.replyToComment === 'function',
      hideComments: typeof p.hideComment === 'function',
      deleteComments: typeof p.deleteComment === 'function',
      readMessages: typeof p.fetchConversations === 'function',
      sendMessages: typeof p.sendMessage === 'function',
      notes: PROVIDER_NOTES[provider] ?? [],
    };
  }

  /** Capability matrix for every platform, plus the workspace's plan-level inbox access. */
  async capabilities(workspaceId: string) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const limits = limitsFor(ws);
    const connected = await this.prisma.socialAccount.findMany({ where: { workspaceId }, select: { provider: true } });
    const providers = Object.values(Provider);
    return {
      plan: { name: limits.name, inbox: limits.inbox, canReplyComments: limits.inbox !== 'view', canSendMessages: limits.inbox === 'full' },
      providers: providers.map((p) => ({ ...this.capabilitiesFor(p), connected: connected.some((c) => c.provider === p) })),
    };
  }

  /** Delivery log for one thread (newest first). */
  history(workspaceId: string, threadId: string) {
    return this.prisma.inboxDelivery.findMany({
      where: { workspaceId, threadId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, provider: true, kind: true, text: true, status: true, error: true, userName: true, attempts: true, createdAt: true, updatedAt: true },
    });
  }

  /** Recent deliveries across the workspace, for the inbox's delivery log panel. */
  recent(workspaceId: string, status?: string) {
    return this.prisma.inboxDelivery.findMany({
      where: { workspaceId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { socialAccount: { select: { id: true, name: true, provider: true } } },
    });
  }

  /**
   * Sends one reply (comment thread) or message (DM thread). Never throws for platform problems: the result
   * says SENT, FAILED or UNSUPPORTED, and the attempt is written to the delivery log.
   */
  async send(user: AuthUser, threadId: string, text: string, opts: { replyToId?: string; requestKey?: string } = {}): Promise<DeliveryResult> {
    const base = { threadId, deliveryId: null, provider: null, account: null, duplicate: false };
    let target: Target;
    try {
      target = await this.resolveTarget(user, threadId, opts.replyToId);
      await this.assertPlan(user.workspaceId, target.kind);
    } catch (err) {
      if (err instanceof DeliveryRefused) return { ...base, status: err.status, error: err.message };
      throw err;
    }
    const caps = this.capabilitiesFor(target.account.provider);
    const account = { id: target.account.id, name: target.account.name };
    const kind = target.kind === 'dm' ? 'MESSAGE' : 'COMMENT_REPLY';

    // Duplicate-submission guard: one delivery row per (thread, request key).
    let delivery = opts.requestKey
      ? await this.prisma.inboxDelivery.findUnique({
          where: { workspaceId_threadId_requestKey: { workspaceId: user.workspaceId, threadId, requestKey: opts.requestKey } },
        })
      : null;
    if (delivery && (delivery.status === 'SENT' || delivery.status === 'PENDING' || delivery.status === 'UNSUPPORTED')) {
      return { ...base, deliveryId: delivery.id, provider: delivery.provider, account, status: delivery.status as DeliveryStatus, error: delivery.error, duplicate: true };
    }
    if (delivery && delivery.attempts >= MAX_ATTEMPTS) {
      return { ...base, deliveryId: delivery.id, provider: delivery.provider, account, status: 'FAILED', error: delivery.error ?? 'Too many attempts', duplicate: true };
    }
    try {
      delivery = delivery
        ? await this.prisma.inboxDelivery.update({ where: { id: delivery.id }, data: { status: 'PENDING', error: null, text } })
        : await this.prisma.inboxDelivery.create({
            data: {
              workspaceId: user.workspaceId,
              socialAccountId: target.account.id,
              threadId,
              provider: target.account.provider,
              kind,
              text,
              status: 'PENDING',
              requestKey: opts.requestKey ?? null,
              userId: user.id,
              userName: user.name,
            },
          });
    } catch (err) {
      // A parallel identical request created the row first: report it as a duplicate instead of sending twice.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { ...base, provider: target.account.provider, account, status: 'PENDING', error: null, duplicate: true };
      }
      throw err;
    }

    const supported = target.kind === 'dm' ? caps.sendMessages : caps.replyToComments;
    if (!supported) {
      const error =
        target.kind === 'dm'
          ? `${caps.displayName} does not allow sending direct messages through its API.`
          : `${caps.displayName} does not allow replying to comments through its API.`;
      await this.prisma.inboxDelivery.update({ where: { id: delivery.id }, data: { status: 'UNSUPPORTED', error } });
      return { ...base, deliveryId: delivery.id, provider: target.account.provider, account, status: 'UNSUPPORTED', error };
    }

    try {
      const externalId = target.kind === 'dm' ? await this.sendDm(user, target, text, delivery.id) : await this.replyToComment(user, target, text);
      await this.prisma.inboxDelivery.update({
        where: { id: delivery.id },
        data: { status: 'SENT', error: null, externalId, attempts: { increment: 1 } },
      });
      return { ...base, deliveryId: delivery.id, provider: target.account.provider, account, status: 'SENT', error: null };
    } catch (err) {
      const message = friendlyError(err);
      this.logger.warn(`Inbox delivery ${delivery.id} (${target.account.provider}) failed: ${message}`);
      await this.prisma.inboxDelivery.update({
        where: { id: delivery.id },
        data: { status: 'FAILED', error: message, attempts: { increment: 1 } },
      });
      return { ...base, deliveryId: delivery.id, provider: target.account.provider, account, status: 'FAILED', error: message };
    }
  }

  /** Sends the same text to several threads (one per platform/conversation), each through its own API. */
  async sendMany(user: AuthUser, threadIds: string[], text: string, requestKey?: string) {
    const unique = [...new Set(threadIds)];
    const results: DeliveryResult[] = [];
    // Sequential on purpose: keeps within per-platform rate limits and gives a stable, ordered result list.
    for (const id of unique) {
      try {
        results.push(await this.send(user, id, text, { requestKey }));
      } catch (err) {
        results.push({ threadId: id, deliveryId: null, provider: null, account: null, status: 'FAILED', error: friendlyError(err), duplicate: false });
      }
    }
    const count = (s: DeliveryStatus) => results.filter((r) => r.status === s).length;
    return { results, summary: { total: results.length, sent: count('SENT'), failed: count('FAILED'), unsupported: count('UNSUPPORTED'), pending: count('PENDING') } };
  }

  // ───────────────────────────────────────────────────────────────────────────

  private async assertPlan(workspaceId: string, kind: 'dm' | 'comment') {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const limits = limitsFor(ws);
    if (limits.inbox === 'view') {
      throw new DeliveryRefused(`The ${limits.name} plan includes a read-only inbox. Upgrade to Creator to reply to comments.`, 'FAILED');
    }
    if (kind === 'dm' && limits.inbox !== 'full') {
      throw new DeliveryRefused(`Replying to direct messages needs the Business plan. Your ${limits.name} plan covers comments and replies.`, 'FAILED');
    }
  }

  private async resolveTarget(user: AuthUser, threadId: string, replyToId?: string): Promise<Target> {
    const [kind, recordId] = threadId.split('_');
    if ((kind !== 'dm' && kind !== 'cm') || !recordId) throw new DeliveryRefused('Invalid thread id', 'FAILED');
    if (kind === 'dm') {
      const conv = await this.prisma.conversation.findFirst({ where: { id: recordId, workspaceId: user.workspaceId }, include: { socialAccount: true } });
      if (!conv) throw new DeliveryRefused('Conversation not found', 'FAILED');
      if (conv.socialAccount.status === 'EXPIRED') throw new DeliveryRefused(`${conv.socialAccount.name}: reconnect this account to reply.`, 'FAILED');
      return { kind: 'dm', account: conv.socialAccount, conversation: conv };
    }
    const root = await this.prisma.comment.findFirst({ where: { id: recordId, workspaceId: user.workspaceId }, include: { socialAccount: true } });
    if (!root) throw new DeliveryRefused('Thread not found', 'FAILED');
    if (root.socialAccount.status === 'EXPIRED') throw new DeliveryRefused(`${root.socialAccount.name}: reconnect this account to reply.`, 'FAILED');
    if (!replyToId || replyToId === root.id) return { kind: 'comment', account: root.socialAccount, comment: root };

    // The reply target must belong to THIS thread (audit PG-17): same account and post, and the root must be
    // one of its ancestors. A comment id from another thread or workspace is rejected.
    const target = await this.prisma.comment.findFirst({
      where: { id: replyToId, workspaceId: user.workspaceId, socialAccountId: root.socialAccountId, externalPostId: root.externalPostId },
    });
    if (!target || !(await this.descendsFrom(target, root))) {
      throw new DeliveryRefused('That comment is not part of this conversation.', 'FAILED');
    }
    return { kind: 'comment', account: root.socialAccount, comment: target };
  }

  private async descendsFrom(comment: Comment, root: Comment) {
    let cur: Pick<Comment, 'externalId' | 'parentExternalId'> | null = comment;
    for (let i = 0; i < 25 && cur; i++) {
      if (cur.externalId === root.externalId) return true;
      if (!cur.parentExternalId) return false;
      cur = await this.prisma.comment.findUnique({
        where: { socialAccountId_externalId: { socialAccountId: root.socialAccountId, externalId: cur.parentExternalId } },
        select: { externalId: true, parentExternalId: true },
      });
    }
    return false;
  }

  private async sendDm(user: AuthUser, target: Extract<Target, { kind: 'dm' }>, text: string, deliveryId: string) {
    const { conversation } = target;
    const result = await this.accounts.withProvider(target.account, (ctx, provider) =>
      provider.sendMessage!(ctx, { externalId: conversation.externalId, participantExternalId: conversation.participantExternalId }, text),
    );
    const now = new Date();
    // When the platform does not return an id, a local key is stored; the next sync adopts the real id.
    const externalId = result?.externalId || `local:${deliveryId}`;
    await this.prisma.$transaction([
      this.prisma.message.upsert({
        where: { conversationId_externalId: { conversationId: conversation.id, externalId } },
        create: { conversationId: conversation.id, externalId, direction: 'OUTBOUND', text, senderName: user.name, sentAt: now },
        update: {},
      }),
      this.prisma.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: now, lastMessagePreview: text.slice(0, 200), unreadCount: 0 },
      }),
    ]);
    return externalId;
  }

  private async replyToComment(user: AuthUser, target: Extract<Target, { kind: 'comment' }>, text: string) {
    const { comment } = target;
    const result = await this.accounts.withProvider(target.account, (ctx, provider) =>
      provider.replyToComment!(ctx, { externalId: comment.externalId, externalPostId: comment.externalPostId }, text),
    );
    if (!result?.externalId) throw new ProviderError('The platform accepted the reply but returned no id; check the post before retrying.');
    await this.prisma.$transaction([
      this.prisma.comment.upsert({
        where: { socialAccountId_externalId: { socialAccountId: comment.socialAccountId, externalId: result.externalId } },
        create: {
          workspaceId: user.workspaceId,
          socialAccountId: comment.socialAccountId,
          externalId: result.externalId,
          externalPostId: comment.externalPostId,
          parentExternalId: comment.externalId,
          postPermalink: comment.postPermalink,
          postPreview: comment.postPreview,
          authorName: target.account.name,
          authorHandle: target.account.username,
          authorAvatar: target.account.avatarUrl,
          text,
          isOwn: true,
          status: 'REPLIED',
          sentiment: classifySentiment(text),
          postedAt: new Date(),
        },
        update: {},
      }),
      this.prisma.comment.update({ where: { id: comment.id }, data: { status: 'REPLIED' } }),
    ]);
    return result.externalId;
  }
}

function friendlyError(err: unknown) {
  const e = err as Error & { status?: number; response?: { message?: string | string[] } };
  const msg = Array.isArray(e?.response?.message) ? e.response!.message.join(', ') : e?.response?.message ?? e?.message;
  return String(msg || 'Unknown error').slice(0, 500);
}
