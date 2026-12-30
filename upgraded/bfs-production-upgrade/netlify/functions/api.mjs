import serverless from 'serverless-http';
import { createBaseApp } from '../../server/createApp.ts';

// Strictly fail-closed serverless handler: never mounts demo accounts, seeded
// in-memory records, or Vite dev middleware on Netlify.
const app = createBaseApp({ strictProduction: true });

export const handler = serverless(app, {
  binary: ['application/pdf', 'application/octet-stream', 'image/*'],
});

export default handler;
