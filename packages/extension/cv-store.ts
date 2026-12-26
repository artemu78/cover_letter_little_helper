import type { Profile } from "@helper/contracts";

interface PendingCV {
  file: File;
  cvId: string;
  version: number;
}

function reconcile(store: IDBObjectStore, id: string, saved: Profile) {
  const prefix = id + "/pending";
  const request = store.openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const staged = cursor.value as PendingCV;
    if (staged.cvId === saved.cvId) {
      store.put(staged.file, id);
      cursor.delete();
    } else if (staged.version < saved.version) {
      cursor.delete();
    }
    // The old single pending entry has no version. Keep it until it matches.
    cursor.continue();
  };
}

export async function storeOriginal(id: string, entry?: PendingCV | Profile) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("cv", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("originals");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Cannot open CV storage"));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("originals", "readwrite");
      const store = transaction.objectStore("originals");
      if (!entry) {
        store.delete(id);
        store.delete(IDBKeyRange.bound(id + "/", id + "/\uffff"));
      } else if ("file" in entry) {
        store.put(entry, id + "/pending/" + entry.cvId);
      } else {
        reconcile(store, id, entry);
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("CV storage transaction aborted"));
    });
  } finally {
    database.close();
  }
}
