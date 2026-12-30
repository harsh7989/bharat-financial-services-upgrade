import { withLambda } from '@netlify/aws-lambda-compat';
import serverless from 'serverless-http';
import { createBaseApp } from '../../server/createApp.ts';

// Strict production application. Demo accounts and in-memory fallback
// routes remain disabled.
const app = createBaseApp({ strictProduction: true });

const lambdaHandler = serverless(app, {
  binary: ['application/pdf', 'application/octet-stream', 'image/*'],
});

// Keep the Lambda handler available for adapter tests.
// Netlify uses the wrapped default export on its modern runtime.
export { lambdaHandler };
export default withLambda(lambdaHandler);
