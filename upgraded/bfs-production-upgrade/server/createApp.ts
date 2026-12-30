import express from 'express';
import {
  getPublicFirebaseConfig,
  isLiveFirebaseServerConfigured,
  registerLiveRoutes,
} from './liveBridge';
import { SECURITY_AUDIT_ITEMS } from '../src/data/demoSeed';

export interface CreateBaseAppOptions {
  strictProduction?: boolean;
}

export function isStrictProductionMode(): boolean {
  if (process.env.NETLIFY === 'true') return true;
  if (Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)) return true;
  if (process.env.BFS_STRICT_PRODUCTION === 'true') return true;
  return process.env.NODE_ENV === 'production' && process.env.BFS_ALLOW_PREVIEW_DEMO !== 'true';
}

export function buildEnvStatus() {
  return [
    { key: 'FIREBASE_SERVICE_ACCOUNT_JSON', configured: isLiveFirebaseServerConfigured(), scope: 'Live Auth & Firestore' },
    { key: 'VITE_FIREBASE_API_KEY / PROJECT', configured: Boolean(getPublicFirebaseConfig()), scope: 'Firebase Web Sign-In' },
    { key: 'UPI_GATEWAY_URL / APP_ID / API_KEY', configured: Boolean(process.env.UPI_GATEWAY_URL && process.env.UPI_APP_ID && process.env.UPI_API_KEY), scope: 'Direct-to-Bank UPI Gateway' },
    { key: 'UPI_WEBHOOK_SECRET / MERCHANT_VPA', configured: Boolean(process.env.UPI_WEBHOOK_SECRET && process.env.UPI_MERCHANT_VPA), scope: 'UPI Webhooks & Payee VPA' },
    { key: 'R2_BUCKET_NAME / ENDPOINT', configured: Boolean(process.env.R2_BUCKET_NAME && process.env.R2_ENDPOINT), scope: 'Private Document Vault' },
    { key: 'BREVO_API_KEY / MAIL_FROM', configured: Boolean(process.env.BREVO_API_KEY && process.env.MAIL_FROM), scope: 'Transactional Email Alerts' },
    { key: 'BFS_BACKUP_EXPORT_TOKEN', configured: Boolean(process.env.BFS_BACKUP_EXPORT_TOKEN), scope: 'Automated Offsite Backup' },
  ];
}

export function createBaseApp(options: CreateBaseAppOptions = {}): express.Express {
  const strictProduction = options.strictProduction ?? isStrictProductionMode();
  const app = express();
  app.disable('x-powered-by');

  // Normalize Netlify rewrite paths so Express always matches /api/* consistently
  // regardless of whether Netlify forwards "/.netlify/functions/api/...", "/api/...", or "/...".
  app.use((req, _res, next) => {
    const rawUrl = req.url || '/';
    if (rawUrl.startsWith('/.netlify/functions/api/')) {
      req.url = '/api/' + rawUrl.slice('/.netlify/functions/api/'.length);
    } else if (rawUrl === '/.netlify/functions/api') {
      req.url = '/api';
    } else if (
      strictProduction &&
      !rawUrl.startsWith('/api/') &&
      rawUrl !== '/api' &&
      !rawUrl.startsWith('/.netlify/functions/')
    ) {
      req.url = '/api' + (rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`);
    }
    next();
  });

  const defaultJsonParser = express.json({ limit: '1mb' });
  const rawWebhookTextParser = express.text({ type: () => true, limit: '1mb' });
  app.use((req, res, next) => {
    if (/^\/api\/(?:applications|leads)\/[^/]+\/documents\/upload\/?$/.test(req.path)) {
      next();
      return;
    }
    if (/^\/\.netlify\/functions\/upi-webhook\/?$/.test(req.path) || /^\/api\/webhooks\/upi\/?$/.test(req.path)) {
      rawWebhookTextParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // Security headers for serverless and standalone parity
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  // Health probe never exposes secrets or falls back to demo mode in strict production.
  app.get('/api/health', (_req, res) => {
    const live = isLiveFirebaseServerConfigured() && Boolean(getPublicFirebaseConfig());
    if (strictProduction && !live) {
      res.status(503).json({
        ok: false,
        mode: 'unconfigured',
        serverConfigured: isLiveFirebaseServerConfigured(),
        firebaseWebConfigured: Boolean(getPublicFirebaseConfig()),
      });
      return;
    }
    res.json({ ok: true, mode: live ? 'live' : 'preview-demo' });
  });

  // Mount real Firebase / Netlify function backend routes ahead of any preview fallback.
  registerLiveRoutes(app, buildEnvStatus, SECURITY_AUDIT_ITEMS, { strictProduction });

  // Strict production explicitly blocks any demo login or unknown /api/* route.
  if (strictProduction) {
    app.all('/api/*', (_req, res) => {
      if (!isLiveFirebaseServerConfigured()) {
        res.status(503).json({ error: 'Live Firebase backend is not configured on this server.' });
        return;
      }
      res.status(404).json({ error: 'API route not found.' });
    });
  }

  return app;
}
