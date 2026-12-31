import { GatewayStore } from './db.js';
import { parseCreditAlert } from './parsers/index.js';

export interface ImapConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  pass: string;
  mailbox: string;
  pollIntervalSeconds: number;
  bankFilterMode: string;
  extraTrustedSenders: string[];
  onWebhookQueued?: () => void;
}

export class ImapAlertListener {
  private readonly store: GatewayStore;
  private readonly cfg: ImapConfig;
  private connected = false;
  private lastSyncAtMs: number | null = null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private client: any = null;
  private busy = false;

  constructor(store: GatewayStore, cfg: ImapConfig) {
    this.store = store;
    this.cfg = cfg;
  }

  getStatus() {
    return {
      enabled: this.cfg.enabled,
      connected: this.connected,
      lastSyncAtMs: this.lastSyncAtMs,
    };
  }

  async start() {
    if (!this.cfg.enabled || !this.cfg.user || !this.cfg.pass) {
      return;
    }
    this.stopped = false;
    void this.syncOnce().catch(() => {});
    const intervalMs = Math.max(5, this.cfg.pollIntervalSeconds || 5) * 1000;
    this.timer = setInterval(() => {
      if (!this.stopped) void this.syncOnce().catch(() => {});
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.client) {
      try {
        await this.client.logout();
      } catch {
        // ignore close failure
      }
      this.client = null;
    }
    this.connected = false;
  }

  private decodeQuotedPrintable(input: string): string {
    const unfolded = input.replace(/=\r?\n/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < unfolded.length; i += 1) {
      if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
        bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        const ch = Buffer.from(unfolded[i], 'utf8');
        for (const b of ch) bytes.push(b);
      }
    }
    return Buffer.from(bytes).toString('utf8');
  }

  private extractPlainTextFromMime(rawSource: Buffer): string {
    const raw = rawSource.toString('utf8');
    const decoded = /=\r?\n|=E2=82=B9|=3D/i.test(raw) ? this.decodeQuotedPrintable(raw) : raw;
    const bodySplit = decoded.split(/\r?\n\r?\n/);
    const bodyPart = bodySplit.length > 1 ? bodySplit.slice(1).join('\n') : decoded;
    return bodyPart
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&#8377;|&#x20b9;/gi, '₹')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 8000);
  }

  async syncOnce() {
    if (this.busy || this.stopped || !this.cfg.enabled) return;
    this.busy = true;
    try {
      const { ImapFlow } = await import('imapflow');
      if (!this.client) {
        this.client = new ImapFlow({
          host: this.cfg.host,
          port: this.cfg.port,
          secure: true,
          auth: { user: this.cfg.user, pass: this.cfg.pass },
          logger: false,
        });
        this.client.on('close', () => {
          this.connected = false;
          this.client = null;
        });
        this.client.on('error', () => {
          this.connected = false;
        });
        await this.client.connect();
        this.connected = true;
      }

      const lock = await this.client.getMailboxLock(this.cfg.mailbox || 'INBOX');
      try {
        const cursorKey = `imap:${this.cfg.user.toLowerCase()}:${this.cfg.mailbox || 'INBOX'}`;
        const uidValidity = String(this.client.mailbox?.uidValidity || '');
        const cursor = this.store.getCursor(cursorKey);

        const processMessage = (msg: any, uid: number) => {
          const fromAddr = msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || '';
          const subject = String(msg.envelope?.subject || '');
          const body = msg.source ? this.extractPlainTextFromMime(Buffer.from(msg.source)) : '';
          const receivedAtMs = msg.internalDate instanceof Date ? msg.internalDate.getTime() : Date.now();

          const parsed = parseCreditAlert(
            {
              channel: 'email',
              sender: fromAddr,
              subject,
              body,
              receivedAtMs,
              externalMessageId: String(msg.envelope?.messageId || `uid-${uidValidity}-${uid}`),
            },
            {
              bankFilterMode: this.cfg.bankFilterMode,
              extraTrustedSenders: this.cfg.extraTrustedSenders,
            },
          );
          const result = this.store.ingestCreditAlert(parsed);
          if (result.outcome === 'matched' || result.outcome === 'unmatched') {
            this.cfg.onWebhookQueued?.();
          }
        };

        // First boot safety skips historic mail; UIDVALIDITY resets process the recent window so outage alerts are never lost.
        if (cursor.uidValidity !== uidValidity) {
          const isReset = cursor.uidValidity !== '';
          const exists = Number(this.client.mailbox?.exists || 0);
          let newestUid = 0;
          if (exists > 0) {
            const windowStart = Math.max(1, exists - 25);
            const recentRange = `${windowStart}:*`;
            for await (const msg of this.client.fetch(recentRange, { uid: true, envelope: true, internalDate: true, source: true })) {
              const uid = Number(msg.uid || 0);
              if (uid > newestUid) newestUid = uid;
              if (isReset) {
                processMessage(msg, uid);
              }
            }
          }
          this.store.saveCursor(cursorKey, uidValidity, newestUid);
          this.connected = true;
          this.lastSyncAtMs = Date.now();
          return;
        }

        const startUid = Math.max(1, cursor.lastUid + 1);
        let maxSeenUid = cursor.lastUid;
        for await (const msg of this.client.fetch(`${startUid}:*`, { uid: true, envelope: true, internalDate: true, source: true }, { uid: true })) {
          const uid = Number(msg.uid || 0);
          if (uid <= cursor.lastUid) continue;
          if (uid > maxSeenUid) maxSeenUid = uid;
          processMessage(msg, uid);
        }

        if (maxSeenUid > cursor.lastUid) {
          this.store.saveCursor(cursorKey, uidValidity, maxSeenUid);
        }
        this.connected = true;
        this.lastSyncAtMs = Date.now();
      } finally {
        lock.release();
      }
    } catch (err) {
      this.connected = false;
      this.client = null;
      console.error('[imap] sync error:', err instanceof Error ? err.message : 'unknown error');
    } finally {
      this.busy = false;
    }
  }
}
