import { chatCollection } from "./chat.ts";
import { previewPath, approvePath, profilePath } from "./profile.ts";
export * from "./chat.ts";
export * from "./providers.ts";
export * from "./profile.ts";
export const endpoint = "https://127.0.0.1:3443";
export const healthPath = "/health";
export const pairPath = "/v1/pair";
export const applicantPath = "/v1/applicant";

export interface Preferences {
  version: number;
  instructions: string;
}

export function isPreferences(value: unknown): value is Preferences {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<Preferences>;
  return typeof data.version === "number" && Number.isSafeInteger(data.version) && data.version >= 0 &&
    typeof data.instructions === "string" && data.instructions.length <= 4000;
}

export function isCredential(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{96}$/.test(value);
}

export interface Health {
  deleted?: true;
  version: 1;
  mode: "local" | "aws";
  owner?: string;
  deploymentId: string;
  capabilities: ["health"] | ["health", "interview"] | ["health", "interview", "letter"];
}

export function isDeploymentId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function isAwsEndpoint(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\/[a-z0-9]{1,63}\.lambda-url\.[a-z0-9-]+\.on\.aws$/.test(value);
}

export function isOwner(value: unknown): value is string {
  return typeof value === "string" && /^\d{12}$/.test(value);
}

export function isLocalHealth(value: unknown): value is Health {
  return isHealth(value) && value.mode === "local";
}

export function isHealth(value: unknown): value is Health {
  if (!value || typeof value !== "object") return false;
  const health = value as Partial<Health>;
  return (health.deleted === undefined || health.deleted === true) && health.version === 1 &&
    (health.mode === "local" || (health.mode === "aws" && isOwner(health.owner))) &&
    isDeploymentId(health.deploymentId) && Array.isArray(health.capabilities) &&
    health.capabilities[0] === "health" &&
    (health.capabilities.length === 1 || (health.capabilities[1] === "interview" &&
      (health.capabilities.length === 2 || (health.capabilities.length === 3 && health.capabilities[2] === "letter"))));
}

export function requestLimit(path: string) {
  if (path === previewPath || path === approvePath || path === profilePath) return 2_000_000;
  if (path === chatCollection) return 200_000;
  return 16384;
}
