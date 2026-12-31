import "server-only";
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getStorage, type Storage } from "firebase-admin/storage";
import { getServerEnv } from "../env";

function hasExplicitCredentials(): boolean {
  const env = getServerEnv();
  return Boolean(
    env.firebaseServiceAccountJson.trim() || process.env.GOOGLE_APPLICATION_CREDENTIALS
  );
}

export function isFirebaseAdminConfigured(): boolean {
  return hasExplicitCredentials();
}

let cachedApp: App | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedApp) return cachedApp;
  if (getApps().length > 0) {
    cachedApp = getApps()[0]!;
    return cachedApp;
  }

  const env = getServerEnv();
  if (env.firebaseServiceAccountJson.trim()) {
    const parsed = JSON.parse(env.firebaseServiceAccountJson);
    cachedApp = initializeApp({
      credential: cert(parsed),
      projectId: env.firebaseProjectId,
      storageBucket: env.firebaseStorageBucket,
    });
  } else {
    cachedApp = initializeApp({
      credential: applicationDefault(),
      projectId: env.firebaseProjectId,
      storageBucket: env.firebaseStorageBucket,
    });
  }
  return cachedApp;
}

export function getAdminAuth(): Auth {
  return getAuth(getFirebaseAdminApp());
}

export function getAdminDb(): Firestore {
  return getFirestore(getFirebaseAdminApp());
}

export function getAdminStorage(): Storage {
  return getStorage(getFirebaseAdminApp());
}
