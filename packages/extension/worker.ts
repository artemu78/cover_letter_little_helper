import { capture, captureKey } from "./vacancy.ts";
import { monitorErrors } from "./diagnostics.ts";

monitorErrors("worker");
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

const captures = new Map<number, { tabId: number; time: number }>();

chrome.action.onClicked.addListener(tab => {
  if (tab.id === undefined) return;
  const action = { tabId: tab.id, time: Date.now() };
  captures.set(tab.windowId, action);
  void chrome.sidePanel.open({ windowId: tab.windowId });
  void capture(tab).then(result => {
    if (captures.get(tab.windowId) !== action) return;
    return chrome.storage.session.set({ [captureKey(action.tabId)]: { url: tab.url, result, time: action.time } });
  });
});

function discard(windowId: number) {
  const action = captures.get(windowId);
  if (!action) return;
  captures.delete(windowId);
  void chrome.storage.session.remove(captureKey(action.tabId));
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (captures.get(windowId)?.tabId !== tabId) discard(windowId);
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url && captures.get(tab.windowId)?.tabId === tabId) discard(tab.windowId);
});
chrome.tabs.onRemoved.addListener((tabId, { windowId }) => {
  if (captures.get(windowId)?.tabId === tabId) discard(windowId);
});
