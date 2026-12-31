export type GatewayMode = 'test' | 'live';
export type AlertChannel = 'email' | 'sms' | 'app_push';
export type OrderStatus = 'PENDING' | 'PAID_VERIFIED' | 'EXPIRED' | 'CANCELLED';
export type MatchStatus = 'MATCHED' | 'UNMATCHED' | 'IGNORED_NON_CREDIT' | 'DUPLICATE' | 'DISMISSED';
export type ParseConfidence = 'high' | 'medium' | 'review';

export type BankCode =
  | 'pnb'
  | 'famapp'
  | 'hdfc'
  | 'icici'
  | 'sbi'
  | 'axis'
  | 'kotak'
  | 'bob'
  | 'canara'
  | 'union'
  | 'federal'
  | 'indusind'
  | 'idfc'
  | 'yesbank'
  | 'indianbank'
  | 'paytm'
  | 'phonepe'
  | 'gpay'
  | 'cred'
  | 'generic';

export interface CreditAlertInput {
  channel: AlertChannel;
  sender: string;
  subject?: string;
  body: string;
  receivedAtMs?: number;
  externalMessageId?: string;
  receivingVpa?: string;
}

export interface ParsedCreditAlert {
  accepted: boolean;
  reason?: string;
  bankCode: BankCode;
  channel: AlertChannel;
  amountPaise: number;
  utr: string | null;
  senderVpa: string | null;
  receivingVpa?: string | null;
  accountLast4: string | null;
  occurredAtMs: number;
  rawHash: string;
  confidence: ParseConfidence;
  trustedSender: boolean;
  sender: string;
  subject: string;
  snippet: string;
}

export interface AppRecord {
  appId: string;
  name: string;
  apiKeyHash: string;
  webhookUrl: string;
  webhookSecret: string;
  merchantVpa: string;
  merchantPayeeName: string;
  bankFilterMode: string;
  active: boolean;
  createdAtMs: number;
}

export interface OrderRecord {
  gatewayOrderId: string;
  appId: string;
  externalOrderId: string;
  targetType: string;
  targetRef: string;
  label: string;
  merchantVpa: string;
  merchantPayeeName: string;
  baseAmountPaise: number;
  payableAmountPaise: number;
  paiseOffset: number;
  currency: 'INR';
  upiUri: string;
  status: OrderStatus;
  mode: GatewayMode;
  utr: string | null;
  matchedEventId: string | null;
  matchedBankCode: string | null;
  matchedChannel: AlertChannel | null;
  createdAtMs: number;
  expiresAtMs: number;
  paidAtMs: number | null;
  cancelledAtMs: number | null;
}

export interface CreditEventRecord {
  eventId: string;
  appId: string | null;
  rawHash: string;
  utr: string | null;
  bankCode: BankCode;
  channel: AlertChannel;
  sender: string;
  amountPaise: number;
  senderVpa: string | null;
  accountLast4: string | null;
  occurredAtMs: number;
  confidence: ParseConfidence;
  trustedSender: boolean;
  snippet: string;
  matchStatus: MatchStatus;
  matchedOrderId: string | null;
  createdAtMs: number;
}

export type WebhookEventType =
  | 'order.paid'
  | 'order.expired'
  | 'order.cancelled'
  | 'credit.unmatched';

export interface WebhookOutboxRecord {
  deliveryId: string;
  appId: string;
  eventType: WebhookEventType;
  payloadJson: string;
  status: 'pending' | 'delivered' | 'dead_letter';
  attempts: number;
  nextRetryAtMs: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  createdAtMs: number;
  deliveredAtMs: number | null;
}

export interface CreateOrderRequest {
  appId: string;
  externalOrderId: string;
  baseAmountPaise: number;
  expiresInSeconds?: number;
  targetType?: string;
  targetRef?: string;
  label?: string;
  merchantVpa?: string;
  merchantPayeeName?: string;
  maxPaiseOffset?: number;
}

export interface HealthSnapshot {
  ok: boolean;
  mode: GatewayMode;
  bankFilterMode: string;
  activeOrders: number;
  unmatchedCredits: number;
  pendingWebhooks: number;
  deadLetterWebhooks: number;
  imapEnabled: boolean;
  imapConnected: boolean;
  lastImapSyncAtMs: number | null;
  lastAlertReceivedAtMs: number | null;
  uptimeSeconds: number;
}
