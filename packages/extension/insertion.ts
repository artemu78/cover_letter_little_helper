import type { ChatSummary, Site } from "@helper/contracts";
import { identify } from "./vacancy.ts";

// Chrome serializes this function. Check the form and write in the same execution.
function application(site: Site, url: string, vacancyId: string, text: string | null) {
  if (location.href !== url || document.visibilityState !== "visible") return false;
  const selector = site === "linkedin.com"
    ? 'textarea[name="coverLetter"], textarea[id="cover-letter"], textarea[aria-label="Cover letter"]'
    : 'textarea[data-qa="vacancy-response-popup-form-letter"], textarea[data-qa="cover-letter"], textarea[name="letter"]';
  const fields = document.querySelectorAll<HTMLTextAreaElement>(selector);
  if (fields.length !== 1) return false;
  const field = fields[0];
  const form = field.form;
  if (!form || field.matches(":disabled, [readonly]") || !field.getClientRects().length ||
    getComputedStyle(field).visibility !== "visible" || field.closest("[hidden], [inert]")) return false;
  const ids = [form.dataset.vacancyId, form.dataset.jobId, form.dataset.jobPostingId].filter(id => id !== undefined);
  const names = ["vacancyId", "vacancy_id", "jobId", "jobPostingId"];
  const inputs = Array.from(form.elements).filter((control): control is HTMLInputElement =>
    control instanceof HTMLInputElement && names.includes(control.name));
  ids.push(...inputs.map(input => input.value));
  // A missing action resolves to the current page and proves nothing about the form.
  if (form.getAttribute("action")?.trim()) {
    const target = new URL(form.action);
    if (target.origin !== location.origin) return false;
    const pathId = /\/(?:vacancy|jobs\/view)\/(\d+)(?:\/|$)/.exec(target.pathname)?.[1];
    if (pathId) ids.push(pathId);
    ids.push(...names.flatMap(name => target.searchParams.getAll(name)));
  }
  if (!ids.length || ids.some(id => id !== vacancyId)) return false;
  if (text === null) return true;
  if (field.maxLength >= 0 && text.length > field.maxLength) return false;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return field.value === text;
}

export async function insert(tab: chrome.tabs.Tab, chat: ChatSummary, text?: string) {
  if (!chat.site || !tab.url || tab.id === undefined || chat.expires <= Date.now()) return false;
  const identity = identify(tab.url);
  if (identity?.site !== chat.site || identity.vacancyId !== chat.vacancyId) return false;
  const current = await chrome.tabs.get(tab.id);
  if (!current.active || current.url !== tab.url || current.windowId !== tab.windowId) return false;
  const clean = text?.replace(/<[^<>]*>/g, "").replace(/[\p{Cc}\p{Cf}]/gu, char => char === "\n" || char === "\t" ? char : "");
  if (clean !== undefined && !clean.trim()) return false;
  const [page] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: application, args: [chat.site, tab.url, chat.vacancyId, clean ?? null],
  });
  return page.result === true;
}
