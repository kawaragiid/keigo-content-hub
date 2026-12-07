import type {
  DeliveryType,
  DestinationRecord,
  MediaAssetRecord,
  NormalizedContent,
  ScrapedItemRecord,
  TemplateRecord,
  WebhookEventType,
} from './types.js';

export interface PluginHealth {
  ok: boolean;
  name: string;
  detail?: string;
  checkedAt: string;
}

export interface IngestorPlugin {
  readonly id: string;
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  healthCheck(): Promise<PluginHealth>;
  onContent(handler: (content: NormalizedContent) => Promise<void>): void;
}

export interface PublishContext {
  item: ScrapedItemRecord;
  assets: MediaAssetRecord[];
  destination: DestinationRecord;
  template: TemplateRecord | null;
  deliveryType: DeliveryType;
  event: WebhookEventType;
  customCaption?: string | null;
  mentionRoleId?: string | null;
  actedByUserId?: string | null;
  sourceDisplayName?: string;
  sourceAvatarUrl?: string | null;
}

export interface PublishResult {
  externalMessageId: string | null;
  deliveredAt: string;
  metadata?: Record<string, unknown>;
}

export interface EditContext extends PublishContext {
  externalMessageId: string;
  newCaption: string;
}

export interface DeleteContext {
  item: ScrapedItemRecord;
  destination: DestinationRecord;
  externalMessageId: string;
  actedByUserId?: string | null;
}

export interface PublisherPlugin {
  readonly type: DestinationRecord['type'];
  publish(ctx: PublishContext): Promise<PublishResult>;
  edit(ctx: EditContext): Promise<void>;
  delete(ctx: DeleteContext): Promise<void>;
  healthCheck(destination: DestinationRecord): Promise<PluginHealth>;
}

export interface StoragePutInput {
  relativePath: string;
  data: Buffer;
}

export interface StorageAdapter {
  readonly driver: string;
  put(input: StoragePutInput): Promise<string>;
  get(pathOrKey: string): Promise<Buffer>;
  exists(pathOrKey: string): Promise<boolean>;
  remove(pathOrKey: string): Promise<void>;
  getDiskUsageBytes?(): Promise<number>;
}
