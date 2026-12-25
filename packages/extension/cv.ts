import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { unzipSync } from "fflate";
import { ConnectionError } from "./connection.ts";
import type { Profile } from "@helper/contracts";

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");

async function pdf(bytes: Uint8Array) {
  const task = getDocument({ data: bytes, isEvalSupported: false, useWasm: false, disableFontFace: true });
  const pages: string[] = [];
  try {
    const document = await task.promise;
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      const text = content.items.map(item => {
        if (!("str" in item)) return "";
        return item.str + (item.hasEOL ? "\n" : "");
      });
      pages.push(text.join(""));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return pages.join("\n");
}

function docx(bytes: Uint8Array) {
  const name = "word/document.xml";
  const xml = unzipSync(bytes, { filter: entry => entry.name === name && entry.originalSize <= 8_000_000 })[name];
  if (!xml) throw new Error("Missing document");
  const document = new DOMParser().parseFromString(new TextDecoder().decode(xml), "application/xml");
  const namespace = document.documentElement.namespaceURI;
  if (!namespace || document.documentElement.localName !== "document") throw new Error("Invalid document");
  const paragraphs = document.getElementsByTagNameNS(namespace, "p");
  return Array.from(paragraphs, paragraph => {
    const parts = paragraph.getElementsByTagNameNS(namespace, "*");
    return Array.from(parts, part => {
      if (part.localName === "t") return part.textContent;
      if (part.localName === "tab") return "\t";
      if (part.localName === "br") return "\n";
      return "";
    }).join("");
  }).join("\n");
}

export async function extract(file: File) {
  if (file.size > 20_000_000) throw new ConnectionError("Выберите файл до 20 МБ.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  try {
    if (/\.pdf$/i.test(file.name)) text = await pdf(bytes);
    if (/\.docx$/i.test(file.name)) text = docx(bytes);
  } catch {
    throw new ConnectionError("Не удалось прочитать файл. Выберите PDF с выделяемым текстом или DOCX.");
  }
  if (!text.trim()) throw new ConnectionError("Текст не найден. Для скана нужен PDF с выделяемым текстом или DOCX.");
  if (text.length > 100000) throw new ConnectionError("Сократите CV до 100 000 символов.");
  return text.trim();
}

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

export async function storeOriginal(id: string, entry: PendingCV | Profile) {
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
      if ("file" in entry) {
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
