declare const SENTRY_ENDPOINT: string;

type Failure = "panel.network" | "panel.http" | "panel.deployment" | "panel.response" |
  "panel.stream" | "panel.turn" | "panel.unhandled" | "worker.unhandled" | "vacancy.capture";

// Build an error event from scratch. No SDK integrations, automatic context,
// breadcrumbs, sessions, tracing, replay or product analytics.
export function reportExtensionError(message: Failure) {
  if (!SENTRY_ENDPOINT) return;
  const event_id = crypto.randomUUID().replaceAll("-", "");
  const body = [
    { event_id },
    { type: "event" },
    { event_id, level: "error", message, platform: "javascript" },
  ].map(item => JSON.stringify(item)).join("\n");
  void fetch(SENTRY_ENDPOINT, {
    method: "POST", body, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    cache: "no-store", signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export function monitorErrors(surface: "panel" | "worker") {
  const report = () => reportExtensionError(surface === "panel" ? "panel.unhandled" : "worker.unhandled");
  globalThis.addEventListener("error", report);
  globalThis.addEventListener("unhandledrejection", report);
}
