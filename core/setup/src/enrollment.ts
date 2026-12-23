import { KeychainStore, type SecretStore, signingKeyFrom } from "@leanish/tool-runtime/secrets";

import { readInstallation, type InstallationOptions } from "./configuration.ts";
import { result, type SetupResult } from "./contracts.ts";
import { descriptor, ownerName, type PermissionLevel, type Tool, type ToolDescriptor } from "./tools.ts";

const TOKEN_EXPIRY_DAYS = 90;
const TOKEN_NAME_LIMIT = 40;

/**
 * GitHub's pre-filled fine-grained PAT form. Repository selection can't be pre-filled, so the person still picks
 * the opted-in repositories. Tool and role come first so the 40-character name limit only cuts the owner.
 */
function tokenUrl(tool: Tool, owner: string, role: string, service: string, permissions: ToolDescriptor["permissions"]): string {
  if (role !== "write" && role !== "read") throw new Error(`Unknown token role ${role}`);
  const query = new URLSearchParams({
    name: `leanish-${tool}-${role}-${owner}`.slice(0, TOKEN_NAME_LIMIT),
    description: `${tool} ${role} token for ${owner}, stored in Keychain as ${service}. Select only the opted-in repositories.`,
    target_name: owner,
    expires_in: String(TOKEN_EXPIRY_DAYS),
  });
  for (const permission of permissions) if (permission[role] !== "none") query.set(permission.name, permission[role]);
  return `https://github.com/settings/personal-access-tokens/new?${query}`;
}

/** The person runs these commands in their own Terminal. No password argument, shell expansion, or secret read. */
export async function enrollment(options: InstallationOptions & { readonly login: string }, home?: string): Promise<SetupResult> {
  const login = ownerName(options.login);
  const { config } = await readInstallation(options, home);
  const { descriptor: contribution } = await descriptor(options.tool);
  const commands = (["write", "read"] as const).map((role) => ({ role,
    tokenUrl: tokenUrl(options.tool, ownerName(options.owner), role, config.secrets[role], contribution.permissions),
    command: `security add-generic-password -U -s '${config.secrets[role]}' -a '${login}' -w`,
  }));
  const tokens = "For each role, open its tokenUrl, select only the opted-in repositories, generate the token, obtain organization approval/SSO as needed, then run its command in your own Terminal; never paste tokens into chat.";
  const repos = config.repos.map(({ repo }) => repo);
  // Records trusted to editors need no key: none is read, so none is asked for.
  if (config.records === "trusted-editors") return result("enroll", "keychain", "needs-confirmation", tokens, { repos, permissions: contribution.permissions, commands });
  // No -U, so an existing key isn't replaced: a new one leaves every open PR of the tool unrecognized.
  const signingKey = {
    service: config.secrets.signing,
    generate: "openssl rand -hex 32 | pbcopy",
    command: `security add-generic-password -s '${config.secrets.signing}' -a '${login}' -w`,
  };
  return result("enroll", "keychain", "needs-confirmation", `${tokens} For the signing key, the first time run signingKey.generate and then its command, pasting at the prompt, and copy something else once it's stored, so the key doesn't stay on the clipboard; on another machine, or if the item exists, reuse the same value rather than generating a new one`, {
    repos, permissions: contribution.permissions, commands, signingKey,
  });
}

export interface PermissionResult {
  readonly role: "write" | "read";
  readonly repo: string;
  readonly permission: string;
  readonly required: PermissionLevel;
  readonly status: "pass" | "fail" | "unverified";
  readonly reason: string;
}

async function tokenRead(fetcher: typeof fetch, token: string, endpoint: string): Promise<Response | undefined> {
  try {
    return await fetcher(`https://api.github.com/${endpoint}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error", signal: AbortSignal.timeout(30_000),
    });
  } catch { return undefined; }
}

/** These reads prove private-repository read capabilities, never complete scopes or write/no-access permissions. */
export async function verifyTokens(
  options: InstallationOptions, home?: string,
  machine: { readonly secrets: SecretStore; readonly fetch: typeof fetch } = { secrets: new KeychainStore(), fetch },
): Promise<SetupResult> {
  const { config } = await readInstallation(options, home);
  const { descriptor: contribution } = await descriptor(options.tool);
  const invalidTokens = (step: string, message: string) => result("verify-tokens", step, "blocked", message, {
    permissions: (["write", "read"] as const).flatMap((role) => config.repos.flatMap(({ repo }) => contribution.permissions.map((permission): PermissionResult => ({
      role, repo, permission: permission.name, required: permission[role], status: "fail", reason: message,
    })))), unverified: [],
  });
  let write: string;
  let read: string;
  try {
    write = await machine.secrets.get(config.secrets.write);
    read = await machine.secrets.get(config.secrets.read);
  } catch { return invalidTokens("keychain", "Keychain lookup failed; unlock or enroll the configured items in your own Terminal"); }
  if (write === "" || read === "" || write === read) return invalidTokens("separation", "Write and read tokens must be nonempty and different");
  if (config.records === "signed") {
    try {
      signingKeyFrom(await machine.secrets.get(config.secrets.signing), config.secrets.signing);
    } catch {
      // The tokens weren't probed: nothing to say about their permissions.
      return result("verify-tokens", "signing-key", "blocked", "The signing key is missing or malformed; enroll it in your own Terminal", { permissions: [], unverified: [] });
    }
  }
  const permissions: PermissionResult[] = [];
  for (const role of ["write", "read"] as const) {
    const token = role === "write" ? write : read;
    const authentication = await tokenRead(machine.fetch, token, "user");
    for (const { repo } of config.repos) {
      const repository = await tokenRead(machine.fetch, token, `repos/${repo}`);
      let isPrivate = false;
      let branch: string | undefined;
      try {
        const body = await repository?.json() as { private?: unknown; default_branch?: unknown } | undefined;
        isPrivate = body?.private === true;
        if (typeof body?.default_branch === "string") branch = body.default_branch;
      } catch { /* Unknown visibility or branch cannot establish a permission. */ }
      const routes: Readonly<Record<string, string | undefined>> = {
        metadata: `repos/${repo}`, contents: `repos/${repo}/contents`, pull_requests: `repos/${repo}/pulls?per_page=1`, issues: `repos/${repo}/issues?per_page=1`,
        actions: `repos/${repo}/actions/runs?per_page=1`, statuses: branch === undefined ? undefined : `repos/${repo}/commits/${encodeURIComponent(branch)}/status`,
      };
      for (const permission of contribution.permissions) {
        const required = permission[role];
        let status: PermissionResult["status"] = "unverified";
        let reason = "Read-only probes cannot prove this grant or absence of extra access; the real test run covers unverified permissions";
        const route = routes[permission.name];
        // A write grant includes reading: its read probe catches a token missing the permission altogether, while the
        // write itself stays for the real test run to prove.
        if (required === "read" || required === "write") {
          const denied = (code: number | undefined) => code !== undefined && [401, 403, 404].includes(code);
          const probe = authentication?.status === 200 && isPrivate && repository?.status === 200 && route !== undefined
            ? permission.name === "metadata" ? repository : await tokenRead(machine.fetch, token, route) : undefined;
          if (denied(authentication?.status) || denied(repository?.status) || denied(probe?.status)) {
            status = "fail";
            reason = "A required authenticated read was denied";
          } else if (probe?.status === 200 && required === "read") {
            status = "pass";
            reason = "Private-repository read capability verified";
          } else if (probe?.status === 200) {
            reason = "Private-repository read capability verified; the write grant is for the real test run to prove";
          }
        }
        permissions.push({ role, repo, permission: permission.name, required, status, reason });
      }
    }
  }
  const failed = permissions.some(({ status }) => status === "fail");
  return result("verify-tokens", "permissions", failed ? "blocked" : "already-done",
    failed ? "Required reads failed; fix token enrollment before the real test run" : "Read probes completed; the explicitly authorized real test run covers unverified permissions",
    { permissions, unverified: permissions.filter(({ status }) => status === "unverified") });
}
