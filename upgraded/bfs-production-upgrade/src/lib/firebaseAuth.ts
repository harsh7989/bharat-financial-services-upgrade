import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  onIdTokenChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

export function getFirebaseAuthInstance(config?: FirebaseWebConfig | null): Auth | null {
  if (cachedAuth) return cachedAuth;
  const effective: FirebaseWebConfig | null =
    config && config.apiKey && config.authDomain && config.projectId && config.appId
      ? config
      : import.meta.env.VITE_FIREBASE_API_KEY &&
          import.meta.env.VITE_FIREBASE_AUTH_DOMAIN &&
          import.meta.env.VITE_FIREBASE_PROJECT_ID &&
          import.meta.env.VITE_FIREBASE_APP_ID
        ? {
            apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
            authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
            projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
            storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
            messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
            appId: import.meta.env.VITE_FIREBASE_APP_ID,
          }
        : null;
  if (!effective) return null;
  cachedApp = getApps()[0] || initializeApp(effective);
  cachedAuth = getAuth(cachedApp);
  return cachedAuth;
}

export async function signInWithFirebaseEmail(
  config: FirebaseWebConfig | null,
  email: string,
  password: string,
): Promise<{ user: User; idToken: string }> {
  const auth = getFirebaseAuthInstance(config);
  if (!auth) throw new Error('Firebase web configuration is missing.');
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await credential.user.getIdToken(true);
  return { user: credential.user, idToken };
}

export async function sendFirebasePasswordReset(config: FirebaseWebConfig | null, email: string): Promise<void> {
  const auth = getFirebaseAuthInstance(config);
  if (!auth) throw new Error('Firebase web configuration is missing.');
  await sendPasswordResetEmail(auth, email.trim());
}

export async function sendCurrentUserVerificationEmail(): Promise<void> {
  if (!cachedAuth?.currentUser) throw new Error('No signed-in user.');
  await sendEmailVerification(cachedAuth.currentUser);
}

export async function refreshCurrentUserIdToken(): Promise<string | null> {
  if (!cachedAuth?.currentUser) return null;
  await cachedAuth.currentUser.reload();
  return cachedAuth.currentUser.getIdToken(true);
}

export async function signOutFirebase(): Promise<void> {
  if (cachedAuth) {
    await signOut(cachedAuth);
  }
}

export function subscribeFirebaseAuth(
  config: FirebaseWebConfig | null,
  callback: (user: User | null, idToken: string | null) => void,
): () => void {
  const auth = getFirebaseAuthInstance(config);
  if (!auth) return () => {};
  return onIdTokenChanged(auth, async user => {
    if (!user) {
      callback(null, null);
      return;
    }
    const token = await user.getIdToken().catch(() => null);
    callback(user, token);
  });
}

export function friendlyFirebaseError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Invalid email or password. Please try again.';
  }
  if (code === 'auth/invalid-email') return 'Enter a valid email address.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Please wait a few minutes and try again.';
  if (code === 'auth/user-disabled') return 'This account is disabled. Contact the System Owner.';
  if (code === 'auth/network-request-failed') return 'Network error contacting Firebase Auth. Check your connection.';
  return err instanceof Error ? err.message : 'Sign-in failed.';
}
