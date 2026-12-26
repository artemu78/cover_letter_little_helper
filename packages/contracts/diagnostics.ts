import {
  applicantPath, chatCollection, chatDetail, chatRoute, decisionRoute, healthPath, letterRoute,
  pairPath, profilePaths, providerRoute, type Event,
} from "./health.ts";

// Only fixed labels may leave this boundary. In particular, never log a route match,
// even for a valid path, since it can contain applicant-controlled identifiers.
function operation(path: string) {
  if (path === healthPath) return "health";
  if (path === pairPath) return "pair";
  if (path === applicantPath) return "applicant";
  if (profilePaths.includes(path)) return "profile";
  if (providerRoute.test(path)) return "provider";
  if (path === chatCollection || chatDetail.test(path)) return "chat";
  if (letterRoute.test(path)) return "letter";
  if (decisionRoute.test(path)) return "decision";
  const route = chatRoute.exec(path);
  if (route) return route[3] ? "operation" : "turn";
  return "unknown";
}

export function reportHttpFailure(path: string, status: number) {
  if (status >= 400) console.error({ operation: operation(path), status });
}

export function reportTurnFailure(failure: Event["failure"]) {
  const known = failure === "invalidKey" || failure === "provider" || failure === "context" || failure === "incomplete";
  console.error({ operation: "turn", failure: known ? failure : "uncertain" });
}
