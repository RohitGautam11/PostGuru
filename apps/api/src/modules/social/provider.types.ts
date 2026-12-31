import { Provider } from '@prisma/client';

export interface ProviderCapabilities {
  /** Max characters for a post body. */
  maxChars: number;
  maxImages: number;
  video: boolean;
  /** Platform refuses text-only posts (Instagram, YouTube). */
  requiresMedia: boolean;
  /** Platform only accepts video (YouTube). */
  requiresVideo: boolean;
  comments: boolean;
  replyComments: boolean;
  hideComments: boolean;
  deleteComments: boolean;
  inbox: boolean;
  analytics: boolean;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
}

/** One connectable identity (a Facebook Page, an IG business account, an X user, ...). */
export interface ConnectedAccount extends OAuthTokens {
  provider: Provider;
  externalId: string;
  name: string;
  username?: string | null;
  avatarUrl?: string | null;
  scopes: string[];
  metadata?: Record<string, unknown>;
  followers?: number | null;
}

/** Decrypted account data handed to provider calls. */
export interface AccountContext {
  id: string;
  externalId: string;
  accessToken: string;
  username?: string | null;
  metadata: Record<string, any>;
}

export interface PublishMedia {
  url: string;
  type: 'IMAGE' | 'VIDEO';
  mimeType: string;
  size?: number;
}

export interface PublishInput {
  text: string;
  media: PublishMedia[];
  link?: string | null;
  /** Used by YouTube (video title). */
  title?: string | null;
  /** SEO keywords/tags (YouTube video tags). */
  tags?: string[] | null;
  /** X: publish as a reply chain (each item ≤ 280 chars). */
  thread?: string[] | null;
  /** Instagram / Facebook: posted as the first comment right after publishing (e.g. hashtags). */
  firstComment?: string | null;
}

export interface PublishResult {
  externalId: string;
  permalink?: string | null;
  /** The platform accepted the post but is still processing it; poll checkPublishStatus until it is live. */
  processing?: boolean;
}

export interface PublishStatus {
  status: 'published' | 'processing' | 'failed';
  externalId?: string;
  permalink?: string | null;
  error?: string;
}

export interface RemoteComment {
  externalId: string;
  externalPostId: string;
  parentExternalId?: string | null;
  postPermalink?: string | null;
  postPreview?: string | null;
  authorExternalId?: string | null;
  authorName: string;
  authorHandle?: string | null;
  authorAvatar?: string | null;
  text: string;
  likeCount?: number;
  hidden?: boolean;
  isOwn?: boolean;
  postedAt: Date;
}

export interface RemoteMessage {
  externalId: string;
  text: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderName?: string | null;
  sentAt: Date;
  attachments?: { type: string; url: string }[];
}

export interface RemoteConversation {
  externalId: string;
  participantExternalId?: string | null;
  participantName: string;
  participantHandle?: string | null;
  participantAvatar?: string | null;
  lastMessageAt: Date;
  snippet?: string | null;
  unreadCount?: number;
  messages: RemoteMessage[];
}

export interface AccountMetrics {
  followers?: number;
  impressions?: number;
  reach?: number;
  engagement?: number;
}

export interface PostMetrics {
  likes?: number;
  comments?: number;
  shares?: number;
  impressions?: number;
}

export interface SocialProvider {
  readonly key: Provider;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  /** True when the app credentials for this provider are present in the environment. */
  isConfigured(): boolean;
  readonly usesPkce: boolean;

  /** Connection flavours this provider offers (e.g. Instagram: creator / business). */
  modes?(): { key: string; configured: boolean }[];
  getAuthUrl(params: { state: string; redirectUri: string; codeChallenge?: string; mode?: string | null }): string;
  handleCallback(params: { code: string; redirectUri: string; codeVerifier?: string | null; mode?: string | null }): Promise<ConnectedAccount[]>;
  refreshTokens?(refreshToken: string): Promise<OAuthTokens>;

  publish(ctx: AccountContext, input: PublishInput): Promise<PublishResult>;
  deletePost?(ctx: AccountContext, externalId: string): Promise<void>;
  /** For asynchronous publishing (TikTok): reports whether an accepted post went live. */
  checkPublishStatus?(ctx: AccountContext, externalId: string): Promise<PublishStatus>;

  /** `knownPostIds` = posts published via PostGuru, for platforms that cannot list an account's posts. */
  fetchComments?(ctx: AccountContext, knownPostIds: string[]): Promise<RemoteComment[]>;
  replyToComment?(ctx: AccountContext, comment: { externalId: string; externalPostId: string }, text: string): Promise<{ externalId: string }>;
  hideComment?(ctx: AccountContext, externalId: string, hidden: boolean): Promise<void>;
  deleteComment?(ctx: AccountContext, externalId: string): Promise<void>;

  fetchConversations?(ctx: AccountContext): Promise<RemoteConversation[]>;
  sendMessage?(
    ctx: AccountContext,
    conversation: { externalId: string; participantExternalId?: string | null },
    text: string,
  ): Promise<{ externalId: string }>;

  fetchAccountMetrics?(ctx: AccountContext): Promise<AccountMetrics>;
  fetchPostMetrics?(ctx: AccountContext, externalId: string): Promise<PostMetrics>;
  /** Live public profile + recent posts, used by Profile Health & SEO. */
  fetchProfile?(ctx: AccountContext): Promise<ProfileSnapshot>;
}

/** A recent post as seen on the platform (including posts made outside PostGuru). */
export interface ProfilePost {
  caption: string;
  publishedAt: Date;
  /** IMAGE, VIDEO, REELS, CAROUSEL_ALBUM, STATUS, LINK ... as reported by the platform. */
  type?: string | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
}

/** Normalised profile fields. `null` = the platform did not return the field (unknown), '' / false = missing. */
export interface ProfileSnapshot {
  name: string;
  username?: string | null;
  bio?: string | null;
  website?: string | null;
  category?: string | null;
  hasAvatar?: boolean | null;
  hasCover?: boolean | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  hasHours?: boolean | null;
  followers: number;
  following?: number | null;
  mediaCount?: number | null;
  profileUrl?: string | null;
  recentPosts: ProfilePost[];
}
