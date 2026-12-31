import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Provider } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountsService } from '../social/accounts.service';
import { ProviderRegistry } from '../social/provider.registry';
import type { ProfileSnapshot } from '../social/provider.types';

/** Platforms with a Profile Health checker. Add a provider here once it implements fetchProfile. */
export const HEALTH_PROVIDERS: Provider[] = [Provider.FACEBOOK, Provider.INSTAGRAM];

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface HealthCheck {
  id: string;
  group: 'profile' | 'seo' | 'activity' | 'content' | 'audience';
  label: string;
  status: CheckStatus;
  weight: number;
  /** What we found. */
  detail: string;
  /** How to fix it (empty when passing). */
  fix: string;
  fixUrl?: string | null;
}

export interface HealthStats {
  postsLast30: number;
  lastPostDaysAgo: number | null;
  avgEngagement: number | null;
  engagementRate: number | null;
  videoShare: number | null;
  avgHashtags: number | null;
  avgCaptionLength: number | null;
}

const DAY = 86_400_000;
const hashtags = (s: string) => (s.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function stats(s: ProfileSnapshot, now = Date.now()): HealthStats {
  const posts = [...s.recentPosts].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
  const withEng = posts.filter((p) => p.likes != null || p.comments != null);
  const avgEngagement = withEng.length
    ? withEng.reduce((t, p) => t + (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0), 0) / withEng.length
    : null;
  const isVideo = (t?: string | null) => /VIDEO|REELS|added_video/i.test(t ?? '');
  return {
    postsLast30: posts.filter((p) => now - p.publishedAt.getTime() <= 30 * DAY).length,
    lastPostDaysAgo: posts[0] ? Math.floor((now - posts[0].publishedAt.getTime()) / DAY) : null,
    avgEngagement: avgEngagement == null ? null : round(avgEngagement),
    engagementRate: avgEngagement != null && s.followers > 0 ? round((avgEngagement / s.followers) * 100, 2) : null,
    videoShare: posts.length ? Math.round((posts.filter((p) => isVideo(p.type)).length / posts.length) * 100) : null,
    avgHashtags: posts.length ? round(posts.reduce((t, p) => t + hashtags(p.caption), 0) / posts.length) : null,
    avgCaptionLength: posts.length ? Math.round(posts.reduce((t, p) => t + p.caption.length, 0) / posts.length) : null,
  };
}

/** Builds the checklist for one account. Fields the platform did not return (null) are skipped, not failed. */
export function scoreProfile(provider: Provider, s: ProfileSnapshot, externalId: string) {
  const st = stats(s);
  const checks: HealthCheck[] = [];
  const add = (c: HealthCheck | null) => c && checks.push(c);
  const fb = provider === Provider.FACEBOOK;
  const editUrl = fb ? `https://www.facebook.com/${s.username || externalId}` : 'https://www.instagram.com/accounts/edit/';
  const editHint = fb ? 'Open your Page → Edit details' : 'Instagram → Edit profile';

  const presence = (id: string, group: HealthCheck['group'], label: string, value: unknown, weight: number, fix: string, soft = false): HealthCheck | null => {
    if (value === null || value === undefined) return null;
    const ok = typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
    return {
      id, group, label, weight,
      status: ok ? 'pass' : soft ? 'warn' : 'fail',
      detail: ok ? (typeof value === 'string' ? value.slice(0, 120) : 'Set') : 'Missing',
      fix: ok ? '' : fix,
      fixUrl: ok ? null : editUrl,
    };
  };

  // ── Profile basics ──
  add(presence('avatar', 'profile', 'Profile picture', s.hasAvatar, 10, `Upload your logo or a clear face photo (at least 320×320). ${editHint}.`));
  if (fb) {
    add(presence('cover', 'profile', 'Cover photo', s.hasCover, 6, 'Add a cover image (1640×624) that shows what you offer, with your offer or tagline in it.'));
    add(presence('username', 'seo', 'Page username (facebook.com/yourname)', s.username, 8, 'Claim a short username that matches your brand, so the Page is easy to find, tag and share.'));
    add(presence('category', 'seo', 'Page category', s.category, 6, 'Pick the most specific category. Facebook uses it to show your Page in search and recommendations.'));
    add(presence('website', 'profile', 'Website link', s.website, 8, 'Add your website or a link page (WhatsApp, booking or shop link) so visitors can act.'));
    const contact = s.phone === null && s.email === null ? null : `${s.phone ?? ''}${s.email ?? ''}`;
    add(presence('contact', 'profile', 'Contact phone or email', contact, 8, 'Add a phone number or email. Pages with contact details get more messages and look more trustworthy.'));
    add(presence('address', 'seo', 'Address (local search)', s.address, 3, 'If customers visit you, add your address so you appear in "near me" and map searches.', true));
    add(presence('hours', 'profile', 'Opening hours', s.hasHours, 3, 'If you serve customers at set times, add opening hours.', true));
  } else {
    if (s.name !== null) {
      const keyword = s.name.trim() && s.name.trim().toLowerCase() !== (s.username ?? '').toLowerCase();
      add({
        id: 'name_keyword', group: 'seo', label: 'Searchable keyword in Name field', weight: 10,
        status: keyword ? 'pass' : 'warn',
        detail: s.name || 'Same as username',
        fix: keyword ? '' : 'Instagram search reads the Name field. Add what you do, e.g. "Riya | Home Baker Pune" (max 64 characters).',
        fixUrl: keyword ? null : editUrl,
      });
    }
    add(presence('website', 'profile', 'Link in bio', s.website, 8, 'Add a link (website, shop, WhatsApp or a link page). It is the only clickable link on your profile.'));
  }

  // ── Bio ──
  if (s.bio !== null && s.bio !== undefined) {
    const len = s.bio.trim().length;
    const good = fb ? 60 : 80;
    add({
      id: 'bio', group: 'seo', label: fb ? 'Bio / description' : 'Bio', weight: 14,
      status: len >= good ? 'pass' : len > 0 ? 'warn' : 'fail',
      detail: len ? `${len} characters: "${s.bio.slice(0, 100)}${s.bio.length > 100 ? '…' : ''}"` : 'Empty',
      fix:
        len >= good
          ? ''
          : `Say what you do, who it's for and where, using 2–3 words people search for, and end with a call to action. Use "Generate with AI" below for ready-made options (${fb ? 'Facebook bio max 101 characters' : 'max 150 characters'}).`,
      fixUrl: len >= good ? null : editUrl,
    });
  }

  // ── Activity ──
  const n = st.postsLast30;
  add({
    id: 'frequency', group: 'activity', label: 'Posting frequency (last 30 days)', weight: 14,
    status: n >= 8 ? 'pass' : n >= 3 ? 'warn' : 'fail',
    detail: `${n} post${n === 1 ? '' : 's'} in the last 30 days`,
    fix: n >= 8 ? '' : 'Aim for 2–4 posts a week. Plan a week at once in the Planner and schedule them from the Composer.',
    fixUrl: n >= 8 ? null : '/planner',
  });
  const d = st.lastPostDaysAgo;
  add({
    id: 'recency', group: 'activity', label: 'Last post', weight: 8,
    status: d !== null && d <= 7 ? 'pass' : d !== null && d <= 21 ? 'warn' : 'fail',
    detail: d === null ? 'No posts yet' : d === 0 ? 'Today' : `${d} day${d === 1 ? '' : 's'} ago`,
    fix: d !== null && d <= 7 ? '' : 'Accounts that go quiet lose reach. Post something this week. Even a behind-the-scenes photo counts.',
    fixUrl: d !== null && d <= 7 ? null : '/composer',
  });

  // ── Content ──
  if (st.videoShare !== null) {
    const v = st.videoShare;
    const target = fb ? 20 : 30;
    add({
      id: 'video', group: 'content', label: fb ? 'Video / Reels in the mix' : 'Reels in the mix', weight: 10,
      status: v >= target ? 'pass' : v > 0 ? 'warn' : 'fail',
      detail: `${v}% of your recent posts are video`,
      fix: v >= target ? '' : `Reels get the most reach from non-followers. Make at least ${target}% of posts short vertical videos (9:16, under 60 seconds).`,
      fixUrl: v >= target ? null : '/composer',
    });
  }
  if (!fb && st.avgHashtags !== null) {
    const h = st.avgHashtags;
    add({
      id: 'hashtags', group: 'seo', label: 'Hashtags per post', weight: 8,
      status: h >= 3 && h <= 10 ? 'pass' : h > 0 ? 'warn' : 'fail',
      detail: `${h} on average`,
      fix: h >= 3 && h <= 10 ? '' : 'Use 3–10 specific hashtags (mix of niche and medium reach). The Composer suggests them for each post.',
    });
  }
  if (st.avgCaptionLength !== null) {
    const c = st.avgCaptionLength;
    add({
      id: 'captions', group: 'seo', label: 'Keyword-rich captions', weight: 6,
      status: c >= 60 ? 'pass' : 'warn',
      detail: `Captions average ${c} characters`,
      fix: c >= 60 ? '' : `${fb ? 'Facebook' : 'Instagram'} search reads captions. Write 1–3 sentences that use the words your customers search for.`,
    });
  }

  // ── Audience ──
  if (st.engagementRate !== null && s.followers >= 100 && s.recentPosts.length >= 3) {
    const r = st.engagementRate;
    const [good, ok] = fb ? [1, 0.3] : [3, 1];
    add({
      id: 'engagement', group: 'audience', label: 'Engagement rate', weight: 12,
      status: r >= good ? 'pass' : r >= ok ? 'warn' : 'fail',
      detail: `${r}% (avg ${st.avgEngagement} interactions per post, ${s.followers} followers)`,
      fix: r >= good ? '' : 'End posts with a question, reply to every comment in the first hour (Inbox), and post when your audience is online (Analytics → best times).',
      fixUrl: r >= good ? null : '/inbox',
    });
  }

  const total = checks.reduce((t, c) => t + c.weight, 0);
  const earned = checks.reduce((t, c) => t + (c.status === 'pass' ? c.weight : c.status === 'warn' ? c.weight / 2 : 0), 0);
  const score = total ? Math.round((earned / total) * 100) : 0;
  const grade = score >= 85 ? 'Excellent' : score >= 70 ? 'Good' : score >= 50 ? 'Needs work' : 'Poor';
  // Biggest wins first: failing high-weight checks, then warnings.
  const order = { fail: 0, warn: 1, pass: 2 } as const;
  checks.sort((a, b) => order[a.status] - order[b.status] || b.weight - a.weight);
  return { score, grade, checks, stats: st };
}

@Injectable()
export class ProfileHealthService {
  private readonly log = new Logger(ProfileHealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly registry: ProviderRegistry,
  ) {}

  private async snapshot(workspaceId: string, accountId: string) {
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: accountId, workspaceId, provider: { in: HEALTH_PROVIDERS } },
    });
    if (!account) throw new NotFoundException('Account not found');
    const provider = this.registry.get(account.provider);
    if (!provider.fetchProfile) throw new NotFoundException('Profile health is not available for this platform yet');
    const profile = await this.accounts.withProvider(account, (ctx) => provider.fetchProfile!(ctx));
    return { account, profile };
  }

  /** All Facebook/Instagram accounts of the workspace, each with its live score (or the error that stopped it). */
  async list(workspaceId: string) {
    const accounts = await this.prisma.socialAccount.findMany({
      where: { workspaceId, provider: { in: HEALTH_PROVIDERS } },
      select: { id: true, provider: true, name: true, username: true, avatarUrl: true, status: true },
      orderBy: [{ provider: 'asc' }, { name: 'asc' }],
    });
    const results = await Promise.all(
      accounts.map(async (a) => {
        if (a.status === 'EXPIRED') return { account: a, error: 'This account needs to be reconnected (Connect Account page).' };
        try {
          const { account, profile } = await this.snapshot(workspaceId, a.id);
          const { recentPosts, ...rest } = profile;
          return {
            account: a,
            profile: { ...rest, postsAnalysed: recentPosts.length },
            ...scoreProfile(a.provider, profile, account.externalId),
          };
        } catch (err) {
          this.log.warn(`Profile health for ${a.id} failed: ${(err as Error).message}`);
          return { account: a, error: `Could not read this profile: ${(err as Error).message}` };
        }
      }),
    );
    return { providers: HEALTH_PROVIDERS, accounts: results };
  }

  /** Profile + a few recent captions, as context for the AI optimiser. */
  async aiContext(workspaceId: string, accountId: string) {
    const { account, profile } = await this.snapshot(workspaceId, accountId);
    return {
      provider: account.provider,
      profile,
      captions: profile.recentPosts.map((p) => p.caption).filter(Boolean).slice(0, 8),
    };
  }
}
