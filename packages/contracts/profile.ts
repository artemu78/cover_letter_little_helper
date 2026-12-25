export const profilePath = "/v1/profile";
export const exportPath = profilePath + "/export";
export const previewPath = "/v1/cv/preview";
export const approvePath = "/v1/cv/approve";
export const profilePaths = [profilePath, exportPath, previewPath, approvePath];

export const kinds = ["employer", "role", "project", "skill", "achievement"] as const;
export const levels = ["Public", "Ask first", "Private"] as const;

export interface Fact {
  id: string;
  kind: typeof kinds[number];
  value: string;
  roleId?: string;
  disclosure: typeof levels[number];
  confirmed: boolean;
  source: "cv" | "interview";
  answeredAt?: number;
}

export interface Story {
  id: string;
  text: string;
  factIds: string[];
  reviewed?: boolean;
}

export interface Profile {
  version: number;
  cvVersion: number;
  text: string;
  facts: Fact[];
  stories: Story[];
}

export interface Proposal extends Fact {
  change: "addition" | "change" | "contradiction";
  decision?: "keep" | "replace";
}

export interface Preview {
  proof: string;
  version: number;
  text: string;
  facts: Proposal[];
  stories: Story[];
}

export const emptyProfile: Profile = { version: 0, cvVersion: 0, text: "", facts: [], stories: [] };
export const validText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= limit && !/[a-f0-9]{96}/i.test(value);
export const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,64}$/.test(id);

export function changedLinks(story: Story, before: Fact[], after: Fact[]) {
  return story.factIds.some(id => {
    const old = before.find(fact => fact.id === id);
    const next = after.find(fact => fact.id === id);
    return old && next && (old.value !== next.value || old.roleId !== next.roleId);
  });
}
