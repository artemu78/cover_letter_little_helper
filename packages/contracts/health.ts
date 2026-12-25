export const endpoint = "https://127.0.0.1:3443";
export const healthPath = "/health";

export interface Health {
  version: 1;
  mode: "local";
  deploymentId: string;
  capabilities: ["health"];
}

export function isDeploymentId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function isLocalHealth(value: unknown): value is Health {
  if (!value || typeof value !== "object") return false;
  const health = value as Partial<Health>;
  return health.version === 1 && health.mode === "local" &&
    isDeploymentId(health.deploymentId) && Array.isArray(health.capabilities) &&
    health.capabilities.length === 1 && health.capabilities[0] === "health";
}
