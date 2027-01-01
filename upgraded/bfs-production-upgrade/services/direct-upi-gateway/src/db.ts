import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildUpiUri, generateOpaqueId, hashApiKey, isValidUpiVpa } from './security.js';
import type {
  AppRecord,
  CreateOrderRequest,
  CreditEventRecord,
  GatewayMode,
  HealthSnapshot,
  OrderRecord,
  ParsedCreditAlert,
  WebhookEventType,
  WebhookOutboxRecord,
} from './types.js';

export interface StoreConfig {
  sqlitePath: string;
  mode: GatewayMode;
  defaultMerchantVpa: string;
  defaultMerchantPayeeName: string;
  bankFilterMode: string;
  maxPaiseOffset: number;
  defaultOrderTtlSeconds: number;
  webhookMaxAttempts: number;
}

export class GatewayStore {
  private readonly db: DatabaseSync;
  private readonly cfg: StoreConfig;
  private readonly startedAtMs = Date.now();

  constructor(cfg: StoreConfig) {
    this.cfg = cfg;
    if (cfg.sqlitePath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(cfg.sqlitePath)), { recursive: true });
    }
    this.db = new DatabaseSync(cfg.sqlitePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS apps (
        app_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        api_key_hash TEXT NOT NULL,
        webhook_url TEXT NOT NULL,
        webhook_secret TEXT NOT NULL,
        merchant_vpa TEXT NOT NULL,
        merchant_payee_name TEXT NOT NULL,
        bank_filter_mode TEXT NOT NULL DEFAULT 'all',
        active INTEGER NOT NULL DEFAULT 1,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        gateway_order_id TEXT PRIMARY KEY,
        app_id TEXT NOT NULL REFERENCES apps(app_id),
        external_order_id TEXT NOT NULL,
        target_type TEXT NOT NULL DEFAULT 'generic',
        target_ref TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT 'Payment',
        merchant_vpa TEXT NOT NULL,
        merchant_payee_name TEXT NOT NULL,
        base_amount_paise INTEGER NOT NULL,
        payable_amount_paise INTEGER NOT NULL,
        paise_offset INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'INR',
        upi_uri TEXT NOT NULL,
        status TEXT NOT NULL,
        mode TEXT NOT NULL,
        utr TEXT,
        matched_event_id TEXT,
        matched_bank_code TEXT,
        matched_channel TEXT,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        paid_at_ms INTEGER,
        cancelled_at_ms INTEGER,
        UNIQUE(app_id, external_order_id)
      );
      CREATE INDEX IF NOT EXISTS idx_orders_active_amount
        ON orders(merchant_vpa, payable_amount_paise, status, expires_at_ms);

      CREATE TABLE IF NOT EXISTS credit_events (
        event_id TEXT PRIMARY KEY,
        app_id TEXT,
        raw_hash TEXT NOT NULL UNIQUE,
        utr TEXT UNIQUE,
        bank_code TEXT NOT NULL,
        channel TEXT NOT NULL,
        sender TEXT NOT NULL,
        amount_paise INTEGER NOT NULL,
        sender_vpa TEXT,
        account_last4 TEXT,
        occurred_at_ms INTEGER NOT NULL,
        confidence TEXT NOT NULL,
        trusted_sender INTEGER NOT NULL DEFAULT 0,
        snippet TEXT NOT NULL,
        match_status TEXT NOT NULL,
        matched_order_id TEXT,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_credit_events_status
        ON credit_events(match_status, occurred_at_ms DESC);

      CREATE TABLE IF NOT EXISTS ingest_cursors (
        cursor_key TEXT PRIMARY KEY,
        uid_validity TEXT NOT NULL DEFAULT '',
        last_uid INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_outbox (
        delivery_id TEXT PRIMARY KEY,
        app_id TEXT NOT NULL REFERENCES apps(app_id),
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at_ms INTEGER NOT NULL,
        last_http_status INTEGER,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL,
        delivered_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_due
        ON webhook_outbox(status, next_retry_at_ms);

      CREATE TABLE IF NOT EXISTS device_tokens (
        device_id TEXT PRIMARY KEY,
        secret TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at_ms INTEGER NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        ref_id TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  close() {
    this.db.close();
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  private logAudit(actor: string, action: string, refId = '', detail = '') {
    this.db
      .prepare('INSERT INTO audit_log (at_ms, actor, action, ref_id, detail) VALUES (?, ?, ?, ?, ?)')
      .run(Date.now(), actor.slice(0, 80), action.slice(0, 80), refId.slice(0, 120), detail.slice(0, 300));
  }

  upsertApp(params: {
    appId: string;
    name: string;
    apiKey: string;
    webhookUrl: string;
    webhookSecret: string;
    merchantVpa?: string;
    merchantPayeeName?: string;
    bankFilterMode?: string;
    active?: boolean;
  }) {
    const appId = params.appId.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,40}$/.test(appId)) {
      throw new Error('Invalid appId format.');
    }
    const existing = this.db.prepare('SELECT app_id FROM apps WHERE app_id = ?').get(appId);
    const vpa = (params.merchantVpa || this.cfg.defaultMerchantVpa).trim();
    const payee = (params.merchantPayeeName || this.cfg.defaultMerchantPayeeName).trim();
    const filter = (params.bankFilterMode || this.cfg.bankFilterMode || 'all').trim();
    if (existing) {
      this.db
        .prepare(
          `UPDATE apps SET name = ?, api_key_hash = ?, webhook_url = ?, webhook_secret = ?,
           merchant_vpa = ?, merchant_payee_name = ?, bank_filter_mode = ?, active = ?
           WHERE app_id = ?`,
        )
        .run(
          params.name.trim(),
          hashApiKey(params.apiKey),
          params.webhookUrl.trim(),
          params.webhookSecret,
          vpa,
          payee,
          filter,
          params.active === false ? 0 : 1,
          appId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO apps (app_id, name, api_key_hash, webhook_url, webhook_secret, merchant_vpa, merchant_payee_name, bank_filter_mode, active, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          appId,
          params.name.trim(),
          hashApiKey(params.apiKey),
          params.webhookUrl.trim(),
          params.webhookSecret,
          vpa,
          payee,
          filter,
          params.active === false ? 0 : 1,
          Date.now(),
        );
    }
  }

  getApp(appId: string): AppRecord | null {
    const row = this.db.prepare('SELECT * FROM apps WHERE app_id = ?').get(appId.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      appId: String(row.app_id),
      name: String(row.name),
      apiKeyHash: String(row.api_key_hash),
      webhookUrl: String(row.webhook_url),
      webhookSecret: String(row.webhook_secret),
      merchantVpa: String(row.merchant_vpa),
      merchantPayeeName: String(row.merchant_payee_name),
      bankFilterMode: String(row.bank_filter_mode),
      active: Number(row.active) === 1,
      createdAtMs: Number(row.created_at_ms),
    };
  }

  listActiveApps(): AppRecord[] {
    const rows = this.db.prepare('SELECT * FROM apps WHERE active = 1').all() as Array<Record<string, unknown>>;
    return rows.map(row => ({
      appId: String(row.app_id),
      name: String(row.name),
      apiKeyHash: String(row.api_key_hash),
      webhookUrl: String(row.webhook_url),
      webhookSecret: String(row.webhook_secret),
      merchantVpa: String(row.merchant_vpa),
      merchantPayeeName: String(row.merchant_payee_name),
      bankFilterMode: String(row.bank_filter_mode),
      active: true,
      createdAtMs: Number(row.created_at_ms),
    }));
  }

  upsertRelayDevice(deviceId: string, secret: string, label = '') {
    if (!deviceId.trim() || !secret.trim()) return;
    this.db
      .prepare(
        `INSERT INTO device_tokens (device_id, secret, label, active, created_at_ms)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(device_id) DO UPDATE SET secret = excluded.secret, label = excluded.label, active = 1`,
      )
      .run(deviceId.trim(), secret.trim(), label.trim(), Date.now());
  }

  getRelayDevice(deviceId: string): { deviceId: string; secret: string; active: boolean } | null {
    const row = this.db
      .prepare('SELECT device_id, secret, active FROM device_tokens WHERE device_id = ?')
      .get(deviceId.trim()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { deviceId: String(row.device_id), secret: String(row.secret), active: Number(row.active) === 1 };
  }

  private mapOrder(row: Record<string, unknown>): OrderRecord {
    return {
      gatewayOrderId: String(row.gateway_order_id),
      appId: String(row.app_id),
      externalOrderId: String(row.external_order_id),
      targetType: String(row.target_type),
      targetRef: String(row.target_ref),
      label: String(row.label),
      merchantVpa: String(row.merchant_vpa),
      merchantPayeeName: String(row.merchant_payee_name),
      baseAmountPaise: Number(row.base_amount_paise),
      payableAmountPaise: Number(row.payable_amount_paise),
      paiseOffset: Number(row.paise_offset),
      currency: 'INR',
      upiUri: String(row.upi_uri),
      status: String(row.status) as OrderRecord['status'],
      mode: String(row.mode) as GatewayMode,
      utr: row.utr ? String(row.utr) : null,
      matchedEventId: row.matched_event_id ? String(row.matched_event_id) : null,
      matchedBankCode: row.matched_bank_code ? String(row.matched_bank_code) : null,
      matchedChannel: row.matched_channel ? (String(row.matched_channel) as OrderRecord['matchedChannel']) : null,
      createdAtMs: Number(row.created_at_ms),
      expiresAtMs: Number(row.expires_at_ms),
      paidAtMs: row.paid_at_ms ? Number(row.paid_at_ms) : null,
      cancelledAtMs: row.cancelled_at_ms ? Number(row.cancelled_at_ms) : null,
    };
  }

  private mapCreditEvent(row: Record<string, unknown>): CreditEventRecord {
    return {
      eventId: String(row.event_id),
      appId: row.app_id ? String(row.app_id) : null,
      rawHash: String(row.raw_hash),
      utr: row.utr ? String(row.utr) : null,
      bankCode: String(row.bank_code) as CreditEventRecord['bankCode'],
      channel: String(row.channel) as CreditEventRecord['channel'],
      sender: String(row.sender),
      amountPaise: Number(row.amount_paise),
      senderVpa: row.sender_vpa ? String(row.sender_vpa) : null,
      accountLast4: row.account_last4 ? String(row.account_last4) : null,
      occurredAtMs: Number(row.occurred_at_ms),
      confidence: String(row.confidence) as CreditEventRecord['confidence'],
      trustedSender: Number(row.trusted_sender) === 1,
      snippet: String(row.snippet),
      matchStatus: String(row.match_status) as CreditEventRecord['matchStatus'],
      matchedOrderId: row.matched_order_id ? String(row.matched_order_id) : null,
      createdAtMs: Number(row.created_at_ms),
    };
  }

  private enqueueWebhook(appId: string, eventType: WebhookEventType, payload: Record<string, unknown>) {
    const deliveryId = generateOpaqueId('dlv', 10);
    const now = Date.now();
    const envelope = {
      deliveryId,
      event: eventType,
      mode: this.cfg.mode,
      occurredAt: new Date(now).toISOString(),
      data: payload,
    };
    this.db
      .prepare(
        `INSERT INTO webhook_outbox (delivery_id, app_id, event_type, payload_json, status, attempts, next_retry_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
      )
      .run(deliveryId, appId, eventType, JSON.stringify(envelope), now, now);
    return deliveryId;
  }

  createOrder(req: CreateOrderRequest, nowMs = Date.now()): OrderRecord {
    return this.runInTx(() => {
      const app = this.getApp(req.appId);
      if (!app || !app.active) throw new Error('Unknown or inactive appId.');
      const existing = this.db
        .prepare('SELECT * FROM orders WHERE app_id = ? AND external_order_id = ?')
        .get(app.appId, req.externalOrderId) as Record<string, unknown> | undefined;
      if (existing) {
        return this.mapOrder(existing);
      }

      if (!Number.isInteger(req.baseAmountPaise) || req.baseAmountPaise < 100 || req.baseAmountPaise > 10000000) {
        throw new Error('baseAmountPaise must be an integer between 100 (₹1.00) and 10000000 (₹1,00,000.00).');
      }
      const merchantVpa = (req.merchantVpa || app.merchantVpa || this.cfg.defaultMerchantVpa).trim();
      const merchantPayeeName = (req.merchantPayeeName || app.merchantPayeeName || this.cfg.defaultMerchantPayeeName).trim();
      if (!isValidUpiVpa(merchantVpa)) {
        throw new Error('Merchant UPI VPA is not configured or invalid.');
      }

      // First expire stale pending orders on this VPA and enqueue order.expired webhooks.
      this.expireStaleOrdersTx(nowMs, merchantVpa);

      const maxOffset = Math.max(0, Math.min(999, req.maxPaiseOffset ?? this.cfg.maxPaiseOffset));
      const activeRows = this.db
        .prepare("SELECT payable_amount_paise FROM orders WHERE merchant_vpa = ? AND status = 'PENDING' AND expires_at_ms > ?")
        .all(merchantVpa, nowMs) as Array<{ payable_amount_paise: number }>;
      const usedAmounts = new Set(activeRows.map(r => Number(r.payable_amount_paise)));

      let chosenOffset = -1;
      for (let offset = 0; offset <= maxOffset; offset++) {
        if (!usedAmounts.has(req.baseAmountPaise + offset)) {
          chosenOffset = offset;
          break;
        }
      }
      if (chosenOffset < 0) {
        throw new Error('All concurrent paise slots for this amount are temporarily in use. Retry in a few minutes.');
      }

      const payableAmountPaise = req.baseAmountPaise + chosenOffset;
      const ttlSeconds = Math.max(120, Math.min(86400, req.expiresInSeconds ?? this.cfg.defaultOrderTtlSeconds));
      const expiresAtMs = nowMs + ttlSeconds * 1000;
      const gatewayOrderId = generateOpaqueId('ord', 8);
      const label = (req.label || `${app.name} Payment`).trim().slice(0, 80);
      const upiUri = buildUpiUri({
        vpa: merchantVpa,
        payeeName: merchantPayeeName,
        amountPaise: payableAmountPaise,
        ref: req.externalOrderId,
        note: label,
      });

      this.db
        .prepare(
          `INSERT INTO orders (
             gateway_order_id, app_id, external_order_id, target_type, target_ref, label,
             merchant_vpa, merchant_payee_name, base_amount_paise, payable_amount_paise, paise_offset,
             currency, upi_uri, status, mode, created_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, 'PENDING', ?, ?, ?)`,
        )
        .run(
          gatewayOrderId,
          app.appId,
          req.externalOrderId,
          (req.targetType || 'generic').slice(0, 40),
          (req.targetRef || '').slice(0, 100),
          label,
          merchantVpa,
          merchantPayeeName,
          req.baseAmountPaise,
          payableAmountPaise,
          chosenOffset,
          upiUri,
          this.cfg.mode,
          nowMs,
          expiresAtMs,
        );

      this.logAudit(app.appId, 'order.created', gatewayOrderId, `ext=${req.externalOrderId} payable=${payableAmountPaise}`);
      const inserted = this.db.prepare('SELECT * FROM orders WHERE gateway_order_id = ?').get(gatewayOrderId) as Record<string, unknown>;
      return this.mapOrder(inserted);
    });
  }

  getOrderById(idOrExternal: string, appId?: string): OrderRecord | null {
    const row = appId
      ? (this.db
          .prepare('SELECT * FROM orders WHERE app_id = ? AND (gateway_order_id = ? OR external_order_id = ?) LIMIT 1')
          .get(appId.toLowerCase(), idOrExternal, idOrExternal) as Record<string, unknown> | undefined)
      : (this.db
          .prepare('SELECT * FROM orders WHERE gateway_order_id = ? OR external_order_id = ? LIMIT 1')
          .get(idOrExternal, idOrExternal) as Record<string, unknown> | undefined);
    return row ? this.mapOrder(row) : null;
  }

  cancelOrder(idOrExternal: string, appId: string, nowMs = Date.now()): OrderRecord | null {
    return this.runInTx(() => {
      const order = this.getOrderById(idOrExternal, appId);
      if (!order) return null;
      if (order.status === 'PAID_VERIFIED') return order;
      if (order.status === 'CANCELLED') return order;
      this.db
        .prepare("UPDATE orders SET status = 'CANCELLED', cancelled_at_ms = ? WHERE gateway_order_id = ?")
        .run(nowMs, order.gatewayOrderId);
      this.enqueueWebhook(order.appId, 'order.cancelled', {
        gatewayOrderId: order.gatewayOrderId,
        externalOrderId: order.externalOrderId,
        status: 'CANCELLED',
        cancelledAtMs: nowMs,
      });
      this.logAudit(appId, 'order.cancelled', order.gatewayOrderId);
      return this.getOrderById(order.gatewayOrderId, appId);
    });
  }

  private expireStaleOrdersTx(nowMs: number, merchantVpa?: string): number {
    const stale = (merchantVpa
      ? this.db
          .prepare("SELECT * FROM orders WHERE merchant_vpa = ? AND status = 'PENDING' AND expires_at_ms <= ?")
          .all(merchantVpa, nowMs)
      : this.db
          .prepare("SELECT * FROM orders WHERE status = 'PENDING' AND expires_at_ms <= ?")
          .all(nowMs)) as Array<Record<string, unknown>>;
    for (const row of stale) {
      const order = this.mapOrder(row);
      this.db.prepare("UPDATE orders SET status = 'EXPIRED' WHERE gateway_order_id = ?").run(order.gatewayOrderId);
      this.enqueueWebhook(order.appId, 'order.expired', {
        gatewayOrderId: order.gatewayOrderId,
        externalOrderId: order.externalOrderId,
        status: 'EXPIRED',
        expiredAtMs: nowMs,
      });
    }
    return stale.length;
  }

  expireStaleOrders(nowMs = Date.now()): number {
    return this.runInTx(() => this.expireStaleOrdersTx(nowMs));
  }

  ingestCreditAlert(parsed: ParsedCreditAlert, nowMs = Date.now()): {
    event: CreditEventRecord | null;
    outcome: 'ignored_non_credit' | 'duplicate' | 'matched' | 'unmatched';
    matchedOrder?: OrderRecord;
  } {
    if (!parsed.accepted) {
      return { event: null, outcome: 'ignored_non_credit' };
    }

    return this.runInTx(() => {
      // Dedupe across channels by rawHash OR non-null UTR
      const dupHash = this.db.prepare('SELECT event_id FROM credit_events WHERE raw_hash = ?').get(parsed.rawHash);
      if (dupHash) return { event: null, outcome: 'duplicate' };
      if (parsed.utr) {
        const dupUtr = this.db.prepare('SELECT event_id FROM credit_events WHERE utr = ?').get(parsed.utr);
        if (dupUtr) return { event: null, outcome: 'duplicate' };
      }

      const eventId = generateOpaqueId('crd', 8);
      // Only high/medium confidence alerts from trusted bank senders auto-match.
      let matchedOrder: OrderRecord | undefined;
      if (parsed.trustedSender && (parsed.confidence === 'high' || parsed.confidence === 'medium')) {
        const activeVpaRows = this.db
          .prepare('SELECT DISTINCT LOWER(TRIM(merchant_vpa)) AS vpa FROM apps WHERE active = 1')
          .all() as Array<{ vpa: string }>;
        const activeVpas = activeVpaRows.map(r => String(r.vpa || '').trim().toLowerCase()).filter(Boolean);
        const normalizedReceivingVpa = parsed.receivingVpa ? String(parsed.receivingVpa).trim().toLowerCase() : '';
        const targetMerchantVpa = normalizedReceivingVpa || (activeVpas.length === 1 ? activeVpas[0] : '');

        if (targetMerchantVpa) {
          // Match active PENDING order on the exact receiving merchant VPA and active app.
          const candidates = this.db
            .prepare(
              `SELECT o.* FROM orders o
               JOIN apps a ON a.app_id = o.app_id AND a.active = 1
               WHERE o.status = 'PENDING'
                 AND LOWER(TRIM(o.merchant_vpa)) = ?
                 AND o.payable_amount_paise = ?
                 AND o.created_at_ms <= ?
                 AND o.expires_at_ms >= ?
               ORDER BY o.created_at_ms ASC`,
            )
            .all(
              targetMerchantVpa,
              parsed.amountPaise,
              parsed.occurredAtMs + 120_000,
              parsed.occurredAtMs - 120_000,
            ) as Array<Record<string, unknown>>;

          if (candidates.length === 1) {
            matchedOrder = this.mapOrder(candidates[0]);
          }
        }
      }

      const matchStatus = matchedOrder ? 'MATCHED' : 'UNMATCHED';
      this.db
        .prepare(
          `INSERT INTO credit_events (
             event_id, app_id, raw_hash, utr, bank_code, channel, sender, amount_paise,
             sender_vpa, account_last4, occurred_at_ms, confidence, trusted_sender, snippet,
             match_status, matched_order_id, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          matchedOrder ? matchedOrder.appId : null,
          parsed.rawHash,
          parsed.utr,
          parsed.bankCode,
          parsed.channel,
          parsed.sender,
          parsed.amountPaise,
          parsed.senderVpa,
          parsed.accountLast4,
          parsed.occurredAtMs,
          parsed.confidence,
          parsed.trustedSender ? 1 : 0,
          parsed.snippet,
          matchStatus,
          matchedOrder ? matchedOrder.gatewayOrderId : null,
          nowMs,
        );

      if (matchedOrder) {
        this.db
          .prepare(
            `UPDATE orders
             SET status = 'PAID_VERIFIED', utr = ?, matched_event_id = ?, matched_bank_code = ?, matched_channel = ?, paid_at_ms = ?
             WHERE gateway_order_id = ?`,
          )
          .run(parsed.utr, eventId, parsed.bankCode, parsed.channel, parsed.occurredAtMs, matchedOrder.gatewayOrderId);

        const updatedOrder = this.getOrderById(matchedOrder.gatewayOrderId)!;
        this.enqueueWebhook(updatedOrder.appId, 'order.paid', {
          gatewayOrderId: updatedOrder.gatewayOrderId,
          externalOrderId: updatedOrder.externalOrderId,
          targetType: updatedOrder.targetType,
          targetRef: updatedOrder.targetRef,
          status: 'PAID_VERIFIED',
          baseAmountPaise: updatedOrder.baseAmountPaise,
          payableAmountPaise: updatedOrder.payableAmountPaise,
          amountPaidPaise: parsed.amountPaise,
          currency: 'INR',
          utr: parsed.utr || '',
          bankCode: parsed.bankCode,
          channel: parsed.channel,
          paidAtMs: parsed.occurredAtMs,
          eventId,
        });
        this.logAudit('verifier', 'credit.auto_matched', updatedOrder.gatewayOrderId, `bank=${parsed.bankCode} paise=${parsed.amountPaise}`);
        const saved = this.db.prepare('SELECT * FROM credit_events WHERE event_id = ?').get(eventId) as Record<string, unknown>;
        return { event: this.mapCreditEvent(saved), outcome: 'matched', matchedOrder: updatedOrder };
      }

      // Broadcast unmatched credit to all active apps so operator sees it immediately in their admin inbox.
      for (const app of this.listActiveApps()) {
        this.enqueueWebhook(app.appId, 'credit.unmatched', {
          eventId,
          bankCode: parsed.bankCode,
          channel: parsed.channel,
          amountPaise: parsed.amountPaise,
          utr: parsed.utr || '',
          senderVpa: parsed.senderVpa || '',
          accountLast4: parsed.accountLast4 || '',
          confidence: parsed.confidence,
          trustedSender: parsed.trustedSender,
          snippet: parsed.snippet,
          occurredAtMs: parsed.occurredAtMs,
        });
      }
      this.logAudit('verifier', 'credit.unmatched', eventId, `bank=${parsed.bankCode} paise=${parsed.amountPaise}`);
      const saved = this.db.prepare('SELECT * FROM credit_events WHERE event_id = ?').get(eventId) as Record<string, unknown>;
      return { event: this.mapCreditEvent(saved), outcome: 'unmatched' };
    });
  }

  listUnmatchedCredits(limit = 100): CreditEventRecord[] {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const rows = this.db
      .prepare("SELECT * FROM credit_events WHERE match_status = 'UNMATCHED' ORDER BY occurred_at_ms DESC LIMIT ?")
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map(r => this.mapCreditEvent(r));
  }

  manualMatchCredit(eventId: string, orderIdOrExternal: string, appId: string, actor = 'admin', nowMs = Date.now()): OrderRecord {
    return this.runInTx(() => {
      const eventRow = this.db.prepare('SELECT * FROM credit_events WHERE event_id = ?').get(eventId) as Record<string, unknown> | undefined;
      if (!eventRow) throw new Error('Credit event not found.');
      const credit = this.mapCreditEvent(eventRow);
      if (credit.matchStatus !== 'UNMATCHED') {
        throw new Error(`Credit event is already ${credit.matchStatus}.`);
      }

      const order = this.getOrderById(orderIdOrExternal, appId);
      if (!order) throw new Error('Target order not found for this app.');
      if (order.status === 'PAID_VERIFIED') throw new Error('Order is already paid.');

      this.db
        .prepare("UPDATE credit_events SET match_status = 'MATCHED', matched_order_id = ?, app_id = ? WHERE event_id = ?")
        .run(order.gatewayOrderId, appId, eventId);
      this.db
        .prepare(
          `UPDATE orders
           SET status = 'PAID_VERIFIED', utr = COALESCE(?, utr), matched_event_id = ?, matched_bank_code = ?, matched_channel = ?, paid_at_ms = ?
           WHERE gateway_order_id = ?`,
        )
        .run(credit.utr, eventId, credit.bankCode, credit.channel, credit.occurredAtMs || nowMs, order.gatewayOrderId);

      const updated = this.getOrderById(order.gatewayOrderId, appId)!;
      this.enqueueWebhook(updated.appId, 'order.paid', {
        gatewayOrderId: updated.gatewayOrderId,
        externalOrderId: updated.externalOrderId,
        targetType: updated.targetType,
        targetRef: updated.targetRef,
        status: 'PAID_VERIFIED',
        baseAmountPaise: updated.baseAmountPaise,
        payableAmountPaise: updated.payableAmountPaise,
        amountPaidPaise: credit.amountPaise,
        currency: 'INR',
        utr: credit.utr || '',
        bankCode: credit.bankCode,
        channel: credit.channel,
        paidAtMs: credit.occurredAtMs || nowMs,
        eventId,
        manualMatch: true,
      });
      this.logAudit(actor, 'credit.manual_match', eventId, `order=${updated.gatewayOrderId}`);
      return updated;
    });
  }

  dismissCredit(eventId: string, actor = 'admin'): boolean {
    const res = this.db
      .prepare("UPDATE credit_events SET match_status = 'DISMISSED' WHERE event_id = ? AND match_status = 'UNMATCHED'")
      .run(eventId);
    if (Number(res.changes) > 0) {
      this.logAudit(actor, 'credit.dismissed', eventId);
      return true;
    }
    return false;
  }

  getCursor(cursorKey: string): { uidValidity: string; lastUid: number } {
    const row = this.db
      .prepare('SELECT uid_validity, last_uid FROM ingest_cursors WHERE cursor_key = ?')
      .get(cursorKey) as Record<string, unknown> | undefined;
    return row
      ? { uidValidity: String(row.uid_validity), lastUid: Number(row.last_uid) }
      : { uidValidity: '', lastUid: 0 };
  }

  saveCursor(cursorKey: string, uidValidity: string, lastUid: number) {
    this.db
      .prepare(
        `INSERT INTO ingest_cursors (cursor_key, uid_validity, last_uid, updated_at_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cursor_key) DO UPDATE SET uid_validity = excluded.uid_validity, last_uid = excluded.last_uid, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(cursorKey, uidValidity, lastUid, Date.now());
  }

  getDueWebhooks(nowMs = Date.now(), limit = 20): WebhookOutboxRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM webhook_outbox
         WHERE status = 'pending' AND next_retry_at_ms <= ?
         ORDER BY created_at_ms ASC LIMIT ?`,
      )
      .all(nowMs, limit) as Array<Record<string, unknown>>;
    return rows.map(row => ({
      deliveryId: String(row.delivery_id),
      appId: String(row.app_id),
      eventType: String(row.event_type) as WebhookEventType,
      payloadJson: String(row.payload_json),
      status: String(row.status) as WebhookOutboxRecord['status'],
      attempts: Number(row.attempts),
      nextRetryAtMs: Number(row.next_retry_at_ms),
      lastHttpStatus: row.last_http_status === null ? null : Number(row.last_http_status),
      lastError: row.last_error === null ? null : String(row.last_error),
      createdAtMs: Number(row.created_at_ms),
      deliveredAtMs: row.delivered_at_ms === null ? null : Number(row.delivered_at_ms),
    }));
  }

  markWebhookDelivered(deliveryId: string, httpStatus: number) {
    this.db
      .prepare("UPDATE webhook_outbox SET status = 'delivered', attempts = attempts + 1, last_http_status = ?, last_error = NULL, delivered_at_ms = ? WHERE delivery_id = ?")
      .run(httpStatus, Date.now(), deliveryId);
  }

  markWebhookRetry(deliveryId: string, attemptsSoFar: number, httpStatus: number | null, errorMsg: string) {
    const nextAttempts = attemptsSoFar + 1;
    if (nextAttempts >= this.cfg.webhookMaxAttempts) {
      this.db
        .prepare("UPDATE webhook_outbox SET status = 'dead_letter', attempts = ?, last_http_status = ?, last_error = ? WHERE delivery_id = ?")
        .run(nextAttempts, httpStatus, errorMsg.slice(0, 300), deliveryId);
      return;
    }
    const backoffMs = Math.min(3600_000, 5_000 * Math.pow(2, nextAttempts));
    this.db
      .prepare('UPDATE webhook_outbox SET attempts = ?, next_retry_at_ms = ?, last_http_status = ?, last_error = ? WHERE delivery_id = ?')
      .run(nextAttempts, Date.now() + backoffMs, httpStatus, errorMsg.slice(0, 300), deliveryId);
  }

  getHealth(imapStatus: { enabled: boolean; connected: boolean; lastSyncAtMs: number | null }): HealthSnapshot {
    const activeOrders = Number(
      (this.db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status = 'PENDING'").get() as { c: number }).c,
    );
    const unmatchedCredits = Number(
      (this.db.prepare("SELECT COUNT(*) AS c FROM credit_events WHERE match_status = 'UNMATCHED'").get() as { c: number }).c,
    );
    const pendingWebhooks = Number(
      (this.db.prepare("SELECT COUNT(*) AS c FROM webhook_outbox WHERE status = 'pending'").get() as { c: number }).c,
    );
    const deadLetterWebhooks = Number(
      (this.db.prepare("SELECT COUNT(*) AS c FROM webhook_outbox WHERE status = 'dead_letter'").get() as { c: number }).c,
    );
    const lastAlert = this.db.prepare('SELECT MAX(created_at_ms) AS m FROM credit_events').get() as { m: number | null };

    return {
      ok: true,
      mode: this.cfg.mode,
      bankFilterMode: this.cfg.bankFilterMode,
      activeOrders,
      unmatchedCredits,
      pendingWebhooks,
      deadLetterWebhooks,
      imapEnabled: imapStatus.enabled,
      imapConnected: imapStatus.connected,
      lastImapSyncAtMs: imapStatus.lastSyncAtMs,
      lastAlertReceivedAtMs: lastAlert.m ? Number(lastAlert.m) : null,
      uptimeSeconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
    };
  }
}
