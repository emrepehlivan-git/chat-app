import type { Identity } from "./crypto";

/**
 * On-device key store. CryptoKey objects are written to IndexedDB as non-extractable.
 * Seen keys (pins) survive sign-out, so a key that changed is still noticed after signing in again.
 */

// Renaming the database would orphan the identities already stored on users' devices.
const DB_NAME = "sohbet-e2e";
const IDENTITIES = "identities";
const PINS = "pins";

export type KeyPin = {
  ownerId: string;
  userId: string;
  /** The key this device saw last. */
  keyId: string;
  verified: boolean;
  /** The key changed and the user has not dismissed the notice yet. */
  keyChanged?: boolean;
};

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(IDENTITIES, { keyPath: "userId" });
      request.result.createObjectStore(PINS, { keyPath: ["ownerId", "userId"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  action: (objects: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const loadIdentity = (userId: string) =>
  run<Identity | undefined>(IDENTITIES, "readonly", (s) => s.get(userId));

export const saveIdentity = (identity: Identity) =>
  run(IDENTITIES, "readwrite", (s) => s.put(identity));

export const deleteIdentity = (userId: string) => run(IDENTITIES, "readwrite", (s) => s.delete(userId));

export const loadPins = (ownerId: string) =>
  run<KeyPin[]>(PINS, "readonly", (s) =>
    s.getAll(IDBKeyRange.bound([ownerId, ""], [ownerId, "￿"])),
  );

export const savePin = (pin: KeyPin) => run(PINS, "readwrite", (s) => s.put(pin));
