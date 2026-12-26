// Copied from leanish/leanish-development core/runtime/src/working-copy/git-clone-auth.ts at c6282df; see PROVENANCE.md.
// Local changes: `gitCloneAuth(token, host)` replaces `resolveGitCloneAuth(needs, env)`; the tool passes its token;
// `gitCallAuth` gives git the token through a pipe instead of its arguments.
/**
 * Clone-time GitHub credential plumbing.
 *
 * The working copy is cloned before any skill runs, so a *private* target
 * repo needs credentials at clone time — and `git clone` over HTTPS does not
 * pick up a token from the environment on its own. The tool passes its own
 * (write) token, read from its secret store; the agent never sees it.
 *
 * Two small pure functions keep the policy out of the workspace: the tool
 * builds the credential, and the workspace decides — per git network call —
 * whether to attach it, based on the target's host. The workspace never reads
 * env-var names itself.
 */

export interface GitCloneAuth {
  /** The GitHub host the token is valid for (compared against the clone URL's hostname). */
  readonly host: string;
  /** A GitHub token usable as the HTTP basic-auth password (`x-access-token:<token>`). */
  readonly token: string;
}

/** Clone-time auth for `host` (github.com unless the tool's config names a GitHub Enterprise host). */
export function gitCloneAuth(token: string, host = "github.com"): GitCloneAuth {
  if (token.length === 0) throw new Error("a git clone token can't be empty");
  if (host.length === 0) throw new Error("a git clone host can't be empty");
  return { host, token };
}

/** What makes one git call authenticate: its extra arguments, and what the caller must write on `CREDENTIAL_FD`. */
export interface GitCallAuth {
  readonly args: ReadonlyArray<string>;
  readonly credential: string;
}

/** The file descriptor on which git's credential helper reads the token. */
export const CREDENTIAL_FD = 3;

/**
 * How to authenticate one network call against `url`; `undefined` (no token) unless `url` is an `https:` URL on
 * `auth.host`, so the token never goes to another host, an SSH URL or a malformed value.
 *
 * A credential helper, set for this call and this host only, reads the token from a pipe: it must not be in git's
 * arguments, its environment or the clone's `.git/config`. Git asks for it once the host answers 401, so a public
 * repository is read without it. The caller must hide `~/.netrc` from git, which would use an account there first.
 * The pipe answers once, so a git call that authenticates several times, such as a recursive clone, needs separate calls.
 */
export function gitCallAuth(auth: GitCloneAuth | undefined, url: string): GitCallAuth | undefined {
  if (auth === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:") return undefined;
  if (parsed.hostname !== auth.host) return undefined;
  // Git would use the URL's account instead of the token's, even to push. A user alone is fine: the helper replaces it.
  const account = url.split("/")[2]?.split("@").slice(0, -1).join("@");
  if (parsed.password !== "" || account?.includes(":")) throw new Error(`a URL with its own password can't be used with the token for ${auth.host}`);
  // Git reads the credential by lines: one with more could set other fields, or be quoted in a warning.
  if (/[\r\n\0]/.test(auth.token)) throw new Error("the git token can't contain line breaks or null characters");
  // Git also calls the helper to store or erase what it used: only `get` has an answer. Shell builtins alone, because
  // the caller's PATH may have nothing else.
  const helper = `!f() { test "$1" = get || return 0; while IFS= read -r line; do printf '%s\\n' "$line"; done <&${CREDENTIAL_FD}; }; f`;
  return {
    // The empty helper drops the ones already set for this host, and leaves other hosts' alone.
    args: ["-c", `credential.https://${auth.host}.helper=`, "-c", `credential.https://${auth.host}.helper=${helper}`],
    credential: `username=x-access-token\npassword=${auth.token}\n`,
  };
}
