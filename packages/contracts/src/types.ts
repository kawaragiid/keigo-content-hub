export type Platform = 'wa' | 'instagram' | 'tiktok' | 'manual' | 'digest';

export type ContentType =
  | 'wa_message'
  | 'ig_feed'
  | 'ig_carousel'
  | 'ig_reel'
  | 'ig_story'
  | 'ig_story_batch'
  | 'tiktok_video'
  | 'tiktok_slideshow'
  | 'manual_ingest'
  | 'digest';

export type TargetMode = 'auto' | 'moderation';
export type SeedMode = 'cursor_only' | 'archive_last_n';
export type ItemStatus =
  | 'ingested'
  | 'pending_review'
  | 'scheduled'
  | 'published'
  | 'rejected'
  | 'filtered'
  | 'archived';

export type DestinationType = 'discord_webhook' | 'outbound_webhook';
export type DeliveryType = 'auto' | 'approved' | 'scheduled' | 'reshare' | 'digest';
export type DeliveryStatus = 'sent' | 'edited' | 'recalled' | 'failed';
export type BurnerStatus = 'active' | 'cooldown' | 'challenge' | 'disabled';

export type WebhookEventType =
  | 'content.published'
  | 'content.updated'
  | 'content.deleted'
  | 'content.reshared'
  | 'digest.published';

export interface NormalizedMediaInput {
  type: 'image' | 'video' | 'document';
  filename: string;
  mimeType: string;
  localPath?: string;
  buffer?: Buffer;
  sourceUrl?: string;
  thumbnailPath?: string;
  sizeBytes?: number;
}

export interface NormalizedContent {
  platform: Platform;
  contentType: ContentType;
  targetId?: number | null;
  nativeId: string;
  batchGroupId?: string | null;
  authorName: string;
  authorAvatarUrl?: string | null;
  caption: string;
  sourceUrl?: string | null;
  publishedAt: string; // ISO8601
  media: NormalizedMediaInput[];
  rawMetadata?: Record<string, unknown>;
}

export interface TargetRecord {
  id: number;
  platform: 'wa' | 'instagram' | 'tiktok';
  identifier: string;
  displayName: string;
  avatarUrl: string | null;
  mode: TargetMode;
  seedMode: SeedMode;
  seedCount: number;
  batchStories: boolean;
  contentTypes: ContentType[];
  pollIntervalMin: number;
  nextCheckAt: string | null;
  lastCheckedAt: string | null;
  lastSeenCursor: string | null;
  lastStoryCursor: string | null;
  emptyPollStreak: number;
  isSeeded: boolean;
  isEnabled: boolean;
  createdAt: string;
}

export type DiscordDisplayStyle = 'minimal' | 'embed_clean' | 'embed_full';

export interface DestinationConfigDiscord {
  channelId: string;
  channelName: string;
  webhookId: string;
  webhookToken: string;
  webhookUrl: string;
  preserveWebhookProfile?: boolean;
  displayStyle?: DiscordDisplayStyle;
  autoTranslateJp?: boolean;
}

export interface DestinationConfigOutbound {
  url: string;
  secret: string;
  mode: 'multipart' | 'json';
  customHeaders?: Record<string, string>;
  timeoutMs?: number;
}

export interface DestinationRecord {
  id: number;
  type: DestinationType;
  name: string;
  configEncJson: string;
  templateId: number | null;
  isEnabled: boolean;
  createdAt: string;
}

export interface TemplateRecord {
  id: number;
  name: string;
  header: string;
  bodyFormat: string;
  footer: string;
  autoThread: boolean;
  autoReactions: string[];
  createdAt: string;
}

export interface RoutingRuleRecord {
  id: number;
  targetId: number;
  contentTypeFilter: ContentType | '*';
  destinationId: number;
  modeOverride: TargetMode | null;
  includeKeywords: string[];
  excludeKeywords: string[];
  mentionRoleId: string | null;
  isEnabled: boolean;
  createdAt: string;
}

export interface BurnerAccountRecord {
  id: number;
  platform: 'instagram' | 'wa';
  label: string;
  sessionBlobEnc: string;
  proxyUrl: string | null;
  status: BurnerStatus;
  cooldownUntil: string | null;
  hourlyReqCount: number;
  hourlyWindowStart: string | null;
  lastUsedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface ScrapedItemRecord {
  id: number;
  archiveCode: string;
  targetId: number | null;
  platform: Platform;
  contentType: ContentType;
  nativeId: string;
  contentHash: string;
  batchGroupId: string | null;
  authorName: string;
  authorAvatarUrl: string | null;
  caption: string;
  sourceUrl: string | null;
  publishedAt: string;
  status: ItemStatus;
  isCatchup: boolean;
  queueMessageId: string | null;
  lockOwnerId: string | null;
  lockExpiresAt: string | null;
  scheduledFor: string | null;
  scheduledDestinationsJson: string | null;
  scheduledCaption: string | null;
  scheduledMentionRoleId: string | null;
  rawMetadataJson: string | null;
  createdAt: string;
}

export interface MediaAssetRecord {
  id: number;
  itemId: number;
  sortOrder: number;
  mediaType: 'image' | 'video' | 'document';
  storageDriver: string;
  filename: string;
  mimeType: string;
  localPath: string;
  thumbPath: string | null;
  sizeBytes: number;
  isCompressed: boolean;
  exceedsLimit: boolean;
  isPruned: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface DeliveryLogRecord {
  id: number;
  itemId: number;
  destinationId: number;
  deliveryType: DeliveryType;
  externalMessageId: string | null;
  actedByUserId: string | null;
  customCaption: string | null;
  mentionRoleId: string | null;
  status: DeliveryStatus;
  errorMessage: string | null;
  deliveredAt: string;
}

export interface DeadLetterJobRecord {
  id: number;
  jobType: 'dispatch' | 'media_ingest' | 'digest';
  itemId: number | null;
  destinationId: number | null;
  payloadJson: string;
  errorMessage: string;
  attempts: number;
  dlqMessageId: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface DigestScheduleRecord {
  id: number;
  name: string;
  cronOrIntervalMinutes: number;
  destinationIds: number[];
  platformFilter: Platform | '*';
  lastRunAt: string | null;
  nextRunAt: string | null;
  isEnabled: boolean;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorId: string;
  action: string;
  payloadJson: string;
  createdAt: string;
}
