/**
 * Links that open GitHub's token pages with the right settings pre-filled.
 *
 * Fine-grained template URLs are documented at
 * https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
 * (name ≤ 40 chars, description ≤ 1024, target_name, expires_in 1–366 | none,
 * and one query parameter per permission). Repository selection can't be
 * pre-filled; the user picks repositories on GitHub.
 */

/** What an organization is used for here; decides which permissions the token needs. */
export interface TokenUse {
  /** Owns source repositories: needs to read tags and manage the webhook. */
  sources: boolean;
  /** Owns sink forks: needs to fork-sync, push tags and create releases. */
  sinks: boolean;
}

export interface TokenPermission {
  /** Query parameter name on GitHub's fine-grained token page. */
  key: "contents" | "repository_hooks" | "workflows" | "metadata";
  label: string;
  access: "read" | "write";
  reason: string;
}

export const TOKEN_LIFETIME_DAYS = 90;

const NAME_MAX = 40;
const DESCRIPTION_MAX = 1024;

/** Valid GitHub user/org login (mirrors the API's validation). */
export function isGitHubLogin(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,38}$/i.test(value);
}

export function tokenPermissions(use: TokenUse): TokenPermission[] {
  const permissions: TokenPermission[] = [
    use.sinks
      ? { key: "contents", label: "Contents", access: "write", reason: "fork sync, tags and releases" }
      : { key: "contents", label: "Contents", access: "read", reason: "read tags to mirror releases" },
  ];
  if (use.sources) permissions.push({ key: "repository_hooks", label: "Webhooks", access: "write", reason: "install the source webhook" });
  if (use.sinks) permissions.push({ key: "workflows", label: "Workflows", access: "write", reason: "sync changes to .github/workflows" });
  permissions.push({ key: "metadata", label: "Metadata", access: "read", reason: "always required" });
  return permissions;
}

function purpose(use: TokenUse): string {
  if (use.sources && use.sinks) return "receive pushes and releases from its sources and propagate them to its forks";
  if (use.sources) return "receive pushes and releases from its source repositories";
  return "fork-sync its repositories and mirror releases onto them";
}

export function fineGrainedTokenUrl(owner: string, use: TokenUse, instance: string): string {
  const params = new URLSearchParams({
    // Logins are ≤ 39 chars, so fall back to the bare login rather than truncating mid-word.
    name: `Repo Syncer: ${owner}`.length <= NAME_MAX ? `Repo Syncer: ${owner}` : owner,
    description: `Used by Repo Syncer (${instance}) to ${purpose(use)}.`.slice(0, DESCRIPTION_MAX),
    target_name: owner,
    expires_in: String(TOKEN_LIFETIME_DAYS),
  });
  for (const permission of tokenPermissions(use)) params.set(permission.key, permission.access);
  return `https://github.com/settings/personal-access-tokens/new?${params.toString()}`;
}

/** Classic tokens can't be scoped to one owner; GitHub honours `scopes` and `description` on this page. */
export function classicTokenUrl(owner: string, use: TokenUse): string {
  const scopes = ["repo"];
  if (use.sources) scopes.push("admin:repo_hook");
  if (use.sinks) scopes.push("workflow");
  const params = new URLSearchParams({ scopes: scopes.join(","), description: `Repo Syncer: ${owner}` });
  return `https://github.com/settings/tokens/new?${params.toString()}`;
}
