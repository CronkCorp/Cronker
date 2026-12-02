import { createSign } from "node:crypto";
import type { Config } from "../config.js";
import { ApiError } from "../http/errors.js";
import type { AppCredentials } from "./app.js";

/**
 * The calls Cronk makes to GitHub, at the addresses in its configuration, so tests and
 * GitHub Enterprise Server can point it elsewhere. Anything GitHub can't answer becomes
 * `github_unavailable`.
 */

/**
 * GitHub couldn't be reached or refused Cronk's request. An outage is GitHub not answering at all, answering with a
 * server error (5xx) or with its rate limit (`limit`), which `GitHubStatus` (`status.ts`) waits out; any other refusal,
 * such as a 401 or 404, is GitHub's answer and no outage.
 */
export class GitHubUnavailable extends ApiError {
  constructor(
    detail: string,
    readonly outage: boolean,
    readonly limit: RateLimited | null = null,
  ) {
    super(502, "github_unavailable", `GitHub couldn't be reached or refused Cronk's request: ${detail}`);
  }
}

const unavailable = (detail: string, outage = false, limit: RateLimited | null = null) => new GitHubUnavailable(detail, outage, limit);

/** Throws GitHub's rate limit as an outage, before an answer that is otherwise a refusal (a 403) is read as one. */
function throwIfLimited(response: Response, what: string): void {
  const limit = rateLimitOf(response);
  if (limit) throw unavailable(`${what} answered ${response.status}, GitHub's rate limit`, true, limit);
}

/** The path under a base address that may itself have a path, such as GitHub Enterprise Server's `/api/v3`. */
export function under(base: URL, path: string): URL {
  return new URL(`${base.href.replace(/\/$/, "")}${path}`);
}

async function call(url: URL, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "Cronk",
        "x-github-api-version": "2022-11-28",
        ...init.headers,
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw unavailable(error instanceof Error ? error.message : String(error), true);
  }
}

async function jsonOf<T>(response: Response, what: string): Promise<T> {
  if (!response.ok) {
    throwIfLimited(response, what);
    throw unavailable(`${what} answered ${response.status}`, response.status >= 500);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw unavailable(`${what} answered something other than JSON`);
  }
}

export interface ConvertedApp {
  id: number;
  slug: string;
  name: string;
  owner: { login: string };
  html_url: string;
  client_id: string;
  client_secret: string;
  webhook_secret: string | null;
  pem: string;
}

/** Turns the code GitHub's manifest flow sends back into the new App's credentials. Works once. */
export async function convertManifest({ github }: Config, code: string): Promise<ConvertedApp> {
  const url = under(github.apiUrl, `/app-manifests/${encodeURIComponent(code)}/conversions`);
  return jsonOf<ConvertedApp>(await call(url, { method: "POST" }), "The manifest conversion");
}

/** Exchanges an OAuth authorization code for a user access token, or nothing if GitHub refuses the code. */
export async function exchangeCode(
  { github }: Config,
  app: AppCredentials,
  code: string,
  redirectUri: string,
): Promise<string | undefined> {
  const response = await call(under(github.url, "/login/oauth/access_token"), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: redirectUri }),
  });
  const body = await jsonOf<{ access_token?: string }>(response, "The OAuth token exchange");
  return body.access_token || undefined;
}

export interface GitHubUser {
  id: number;
  login: string;
  /** The account's primary email, if GitHub says it is verified. */
  verifiedEmail: string | null;
}

/** The GitHub account a user access token belongs to. */
export async function userOf({ github }: Config, token: string): Promise<GitHubUser> {
  const headers = { authorization: `Bearer ${token}` };
  const user = await jsonOf<{ id: number; login: string }>(await call(under(github.apiUrl, "/user"), { headers }), "/user");
  const emails = await call(under(github.apiUrl, "/user/emails"), { headers });
  // Without the email permission there is no verified email to go by, which is not an error.
  const list = emails.ok ? await jsonOf<{ email: string; primary: boolean; verified: boolean }[]>(emails, "/user/emails") : [];
  const primary = list.find((e) => e.primary && e.verified);
  return { id: user.id, login: user.login, verifiedEmail: primary?.email ?? null };
}

/** The GitHub account with this login, or nothing if there is none. */
export async function accountByLogin({ github }: Config, login: string): Promise<{ id: number; login: string } | undefined> {
  const response = await call(under(github.apiUrl, `/users/${encodeURIComponent(login)}`));
  if (response.status === 404) return undefined;
  return jsonOf<{ id: number; login: string }>(response, "/users");
}

/** The App's identity on GitHub's API: its id and private key. */
export interface AppKey {
  appId: number;
  privateKey: string;
}

/**
 * A JSON web token the App signs with its private key, which GitHub takes as the App itself
 * for ten minutes at most. Backdated a minute against clocks running apart.
 */
export function appJwt({ appId, privateKey }: AppKey, now: Date): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const encode = (part: unknown) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: seconds - 60, exp: seconds + 540, iss: String(appId) })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

/** Every item of a list GitHub pages through, following its `Link: <…>; rel="next"` headers. */
async function allPages<T>(first: URL, token: string, what: string, itemsOf: (body: unknown) => T[]): Promise<T[]> {
  const items: T[] = [];
  let url: URL | undefined = first;
  url.searchParams.set("per_page", "100");
  // GitHub caps what it lists; 100 pages of 100 is far beyond any installation Cronk serves.
  for (let pages = 0; url && pages < 100; pages++) {
    const response = await call(url, { headers: { authorization: `Bearer ${token}` } });
    items.push(...itemsOf(await jsonOf<unknown>(response, what)));
    const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
    // The token goes only where the first page came from.
    url = next && new URL(next).origin === first.origin ? new URL(next) : undefined;
  }
  return items;
}

export interface AppOnGitHub {
  slug: string;
  owner: { login: string; type: string };
  permissions: Record<string, string>;
  events: string[];
}

/** The App as GitHub has it now, with what it asks for, edited by hand or not. */
export async function appOnGitHub({ github }: Config, jwt: string): Promise<AppOnGitHub> {
  const response = await call(under(github.apiUrl, "/app"), { headers: { authorization: `Bearer ${jwt}` } });
  return jsonOf<AppOnGitHub>(response, "/app");
}

/** Where the App's webhook deliveries go, and whether they're signed; nothing if it has no webhook. */
export async function appWebhook({ github }: Config, jwt: string): Promise<{ url: string; hasSecret: boolean } | undefined> {
  const response = await call(under(github.apiUrl, "/app/hook/config"), { headers: { authorization: `Bearer ${jwt}` } });
  if (response.status === 404) return undefined;
  const config = await jsonOf<{ url?: string; secret?: string | null }>(response, "/app/hook/config");
  return { url: config.url ?? "", hasSecret: Boolean(config.secret) };
}

export interface InstallationOnGitHub {
  id: number;
  account: { login: string };
  html_url: string;
  /** What the installation's owner has accepted, which may lag behind what the App asks for. */
  permissions: Record<string, string>;
}

/** Every installation of the App. */
export async function appInstallations({ github }: Config, jwt: string): Promise<InstallationOnGitHub[]> {
  return allPages(under(github.apiUrl, "/app/installations"), jwt, "/app/installations", (body) => body as InstallationOnGitHub[]);
}

/** A new token for acting on one installation's Repositories, and when GitHub says it expires. */
export async function installationToken(
  { github }: Config,
  jwt: string,
  installationId: number,
): Promise<{ token: string; expiresAt: Date }> {
  const url = under(github.apiUrl, `/app/installations/${installationId}/access_tokens`);
  const response = await call(url, { method: "POST", headers: { authorization: `Bearer ${jwt}` } });
  const body = await jsonOf<{ token: string; expires_at: string }>(response, "The installation token request");
  return { token: body.token, expiresAt: new Date(body.expires_at) };
}

/** The repositories an installation covers. */
export async function installationRepositories({ github }: Config, token: string): Promise<{ id: number; full_name: string }[]> {
  return allPages(
    under(github.apiUrl, "/installation/repositories"),
    token,
    "/installation/repositories",
    (body) => (body as { repositories: { id: number; full_name: string }[] }).repositories,
  );
}

/** A repository as GitHub's API answers about it, with the merge methods its settings allow, if GitHub says. */
export interface RepositoryOnGitHub {
  id: number;
  full_name: string;
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
  /** Its default branch, such as `main`. */
  default_branch?: string;
}

/** A repository by GitHub's id, as an installation covering it sees it now; nothing if it no longer covers it. */
export async function repositoryById({ github }: Config, token: string, id: number): Promise<RepositoryOnGitHub | undefined> {
  const response = await call(under(github.apiUrl, `/repositories/${id}`), { headers: { authorization: `Bearer ${token}` } });
  throwIfLimited(response, "/repositories");
  if (response.status === 404 || response.status === 403) return undefined;
  return jsonOf<RepositoryOnGitHub>(response, "/repositories");
}

/** A Pull Request as GitHub has it now. `mergeable` is null while GitHub is still working it out, as after a push. */
export interface PullRequestOnGitHub {
  state: string;
  merged?: boolean;
  /** Whether it merges cleanly into its base branch: `false` when it conflicts, `null` while GitHub works it out. */
  mergeable: boolean | null;
  /**
   * GitHub's fuller answer: `behind` when it merges cleanly but its base branch has commits its head lacks, as well as
   * `clean`, `dirty`, `blocked`, `unstable` and `unknown`.
   */
  mergeable_state?: string;
  head: { sha: string };
  /** Its base branch, and the commit of it GitHub worked mergeability out against. */
  base: { ref: string; sha: string };
}

const repoPath = (fullName: string) => `/repos/${fullName.split("/").map(encodeURIComponent).join("/")}`;

const pullPath = (fullName: string, number: number) => `${repoPath(fullName)}/pulls/${number}`;

/** A Pull Request of a repository, by `owner/name` and number, as an installation covering it sees it; nothing if it can't. */
export async function pullRequestOnGitHub(
  { github }: Config,
  token: string,
  fullName: string,
  number: number,
): Promise<PullRequestOnGitHub | undefined> {
  const response = await call(under(github.apiUrl, pullPath(fullName, number)), { headers: { authorization: `Bearer ${token}` } });
  throwIfLimited(response, "The Pull Request");
  if (response.status === 404 || response.status === 403) return undefined;
  return jsonOf<PullRequestOnGitHub>(response, "The Pull Request");
}

/** A check run on a commit, as GitHub's API lists it. */
export interface CheckRunOnGitHub {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
}

/** A commit status on a commit, as GitHub's API lists it. */
export interface StatusOnGitHub {
  id: number;
  context: string;
  state: string;
  target_url: string | null;
}

/**
 * The check runs and commit statuses on a commit of a repository, by `owner/name`, as an installation covering it sees
 * them now, every one of each, newest status first as GitHub lists them.
 */
export async function checksOnGitHub(
  { github }: Config,
  token: string,
  fullName: string,
  sha: string,
): Promise<{ checkRuns: CheckRunOnGitHub[]; statuses: StatusOnGitHub[] }> {
  const commitPath = `${repoPath(fullName)}/commits/${encodeURIComponent(sha)}`;
  const checkRuns = await allPages(under(github.apiUrl, `${commitPath}/check-runs`), token, "The commit's check runs", (body) =>
    (body as { check_runs?: CheckRunOnGitHub[] }).check_runs ?? [],
  );
  const statuses = await allPages(under(github.apiUrl, `${commitPath}/statuses`), token, "The commit's statuses", (body) =>
    Array.isArray(body) ? (body as StatusOnGitHub[]) : [],
  );
  return { checkRuns, statuses };
}

export type MergeMethod = "merge" | "squash" | "rebase";

/**
 * Asks GitHub to merge a Pull Request by the method (GitHub's own default without one), only while its head is still `sha`. GitHub's refusals (405 when
 * it can't be merged that way, 409 when its head moved, 422 when it isn't valid) come back with GitHub's message.
 */
export async function mergeOnGitHub(
  { github }: Config,
  token: string,
  fullName: string,
  number: number,
  { method, sha }: { method: MergeMethod | undefined; sha: string },
): Promise<{ merged: true; sha: string | null } | { merged: false; status: number; message: string }> {
  const response = await call(under(github.apiUrl, `${pullPath(fullName, number)}/merge`), {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(method ? { merge_method: method, sha } : { sha }),
  });
  if (response.status === 405 || response.status === 409 || response.status === 422) {
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    return { merged: false, status: response.status, message: typeof body.message === "string" ? body.message : "" };
  }
  const merged = await jsonOf<{ sha?: unknown }>(response, "The merge");
  return { merged: true, sha: typeof merged?.sha === "string" ? merged.sha : null };
}

/**
 * Asks GitHub to bring a Pull Request's branch up to date with its base branch, by merging the base into it, only while
 * its head is still `expectedHeadSha`. GitHub answers 202 and updates it in the background, delivering the push as a
 * `pull_request` `synchronize`; its refusals (422 when the head moved or the update conflicts, 403 and 405 when it may
 * not) come back with GitHub's message.
 */
export async function updateBranchOnGitHub(
  { github }: Config,
  token: string,
  fullName: string,
  number: number,
  expectedHeadSha: string,
): Promise<{ updated: true } | { updated: false; status: number; message: string }> {
  const response = await call(under(github.apiUrl, `${pullPath(fullName, number)}/update-branch`), {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ expected_head_sha: expectedHeadSha }),
  });
  throwIfLimited(response, "The branch update");
  if (response.status === 403 || response.status === 405 || response.status === 409 || response.status === 422) {
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    return { updated: false, status: response.status, message: typeof body.message === "string" ? body.message : "" };
  }
  await jsonOf<unknown>(response, "The branch update");
  return { updated: true };
}

/** The commit a branch of a repository, by `owner/name`, points at; nothing if it has no such branch. */
export async function branchHead(config: Config, token: string, fullName: string, branch: string): Promise<string | undefined> {
  return refTarget(config, token, fullName, "heads", branch);
}

/**
 * How commit `head` of a repository, by `owner/name`, stands to commit `base`, as GitHub's compare answers: `identical`,
 * `ahead` (`base` is an ancestor of `head`), `behind` or `diverged`; nothing when GitHub knows either commit by neither
 * name nor sha.
 */
export async function compareCommits(
  { github }: Config,
  token: string,
  fullName: string,
  base: string,
  head: string,
): Promise<"identical" | "ahead" | "behind" | "diverged" | undefined> {
  const range = `${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
  const response = await call(under(github.apiUrl, `${repoPath(fullName)}/compare/${range}`), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return undefined;
  const body = await jsonOf<{ status?: unknown }>(response, "The comparison");
  const status = body.status;
  return status === "identical" || status === "ahead" || status === "behind" || status === "diverged" ? status : undefined;
}

/** What a tag of a repository, by `owner/name`, points at; nothing if it has no such tag. */
export async function tagTarget(config: Config, token: string, fullName: string, tag: string): Promise<string | undefined> {
  return refTarget(config, token, fullName, "tags", tag);
}

async function refTarget(
  { github }: Config,
  token: string,
  fullName: string,
  kind: "heads" | "tags",
  name: string,
): Promise<string | undefined> {
  const ref = name.split("/").map(encodeURIComponent).join("/");
  const response = await call(under(github.apiUrl, `${repoPath(fullName)}/git/ref/${kind}/${ref}`), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return undefined;
  const body = await jsonOf<{ ref?: unknown; object?: { sha?: unknown } }>(response, kind === "heads" ? "The branch" : "The tag");
  // GitHub answers a prefix of several refs with a list, so only an exact match counts.
  if (Array.isArray(body) || body.ref !== `refs/${kind}/${name}` || typeof body.object?.sha !== "string") return undefined;
  return body.object.sha;
}

/**
 * Creates a ref, such as `refs/heads/release/v0.3.0`, at a commit of a repository by `owner/name`. GitHub's refusal of
 * a ref that already exists (422) comes back with its message.
 */
export async function createRef(
  { github }: Config,
  token: string,
  fullName: string,
  ref: string,
  sha: string,
): Promise<{ created: true } | { created: false; status: number; message: string }> {
  const response = await call(under(github.apiUrl, `${repoPath(fullName)}/git/refs`), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ref, sha }),
  });
  if (response.status === 409 || response.status === 422) {
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    return { created: false, status: response.status, message: typeof body.message === "string" ? body.message : "" };
  }
  await jsonOf<unknown>(response, "The ref creation");
  return { created: true };
}

/**
 * Creates a GitHub Release of a repository, by `owner/name`, for an existing tag, with its name and Markdown notes:
 * its address on GitHub. GitHub's refusal, such as a Release that already exists for the tag (422), comes back with
 * its message.
 */
export async function createGitHubRelease(
  { github }: Config,
  token: string,
  fullName: string,
  release: { tag: string; name: string; body: string },
): Promise<{ created: true; url: string } | { created: false; status: number; message: string }> {
  const response = await call(under(github.apiUrl, `${repoPath(fullName)}/releases`), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ tag_name: release.tag, name: release.name, body: release.body }),
  });
  if (response.status === 409 || response.status === 422) {
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    return { created: false, status: response.status, message: typeof body.message === "string" ? body.message : "" };
  }
  const body = await jsonOf<{ html_url?: unknown }>(response, "The release creation");
  if (typeof body.html_url !== "string") throw unavailable("GitHub answered the release creation without its address.");
  return { created: true, url: body.html_url };
}

/** One attempt at one of the App's webhook deliveries, as GitHub's delivery log lists it. */
export interface DeliveryAttemptOnGitHub {
  /** The attempt's id, which a redelivery is asked for by. */
  id: number;
  /** The delivery's `X-GitHub-Delivery` id, the same for each attempt at it. */
  guid: string;
  event: string;
  /** The HTTP status Cronk answered with, or 0 if GitHub got no answer. */
  status_code: number;
}

/** Every attempt at the App's webhook deliveries GitHub still keeps (three days), newest first. */
export async function appDeliveries({ github }: Config, jwt: string): Promise<DeliveryAttemptOnGitHub[]> {
  const first = under(github.apiUrl, "/app/hook/deliveries");
  return allPages(first, jwt, "/app/hook/deliveries", (body) => body as DeliveryAttemptOnGitHub[]);
}

/** Asks GitHub to send a delivery again, by the id of one attempt at it. */
export async function redeliver({ github }: Config, jwt: string, attemptId: number): Promise<void> {
  const url = under(github.apiUrl, `/app/hook/deliveries/${attemptId}/attempts`);
  const response = await call(url, { method: "POST", headers: { authorization: `Bearer ${jwt}` } });
  if (!response.ok) throw unavailable(`The redelivery request answered ${response.status}`);
}

/** An issue as GitHub's issues list answers about it; one with `pull_request` is a Pull Request. */
export interface IssueOnGitHub {
  node_id: string;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  /** Why it was closed: `completed`, `not_planned` or `reopened`; null for an open one or one GitHub doesn't say. */
  state_reason?: string | null;
  labels: (string | { name?: string | null })[];
  created_at: string;
  pull_request?: unknown;
  /** How many sub-issues it has, if GitHub says; an import asks for them only where there are some. */
  sub_issues_summary?: { total?: number } | null;
  /** How many issues block it, if GitHub says; an import asks for them only where there are some. */
  issue_dependencies_summary?: { blocked_by?: number; total_blocked_by?: number } | null;
  /** Who opened it; null for an account GitHub has since deleted. */
  user?: AccountOnGitHub | null;
  assignees?: AccountOnGitHub[] | null;
}

/** A GitHub account as an issue or a Comment names it. */
export interface AccountOnGitHub {
  id: number;
  login: string;
}

/** A Comment on an issue, as GitHub lists it. */
export interface IssueCommentOnGitHub {
  body: string | null;
  created_at: string;
  /** Who wrote it; null for an account GitHub has since deleted. */
  user?: AccountOnGitHub | null;
}

/** GitHub's rate limit, when it answers with one. */
export interface RateLimited {
  kind: "rate_limited";
  retryAfter: string | null;
  reset: string | null;
}

/**
 * GitHub's rate limit, with the headers saying when it lifts, if a response is one: a 429, or a 403 with no requests
 * remaining or a `Retry-After`, as GitHub documents; any other 403 is a refusal.
 */
function rateLimitOf(response: Response): RateLimited | null {
  const retryAfter = response.headers.get("retry-after");
  if (response.status === 429 || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || retryAfter !== null))) {
    return { kind: "rate_limited", retryAfter, reset: response.headers.get("x-ratelimit-reset") };
  }
  return null;
}

/**
 * One page of a repository's issues, open and closed, oldest first, as an installation covering it sees them, with
 * whether GitHub has a page after it. Oldest first keeps the pages steady while new issues are filed, so an import
 * resumes by page number. A refusal (GitHub's 403, 404 or 410) comes back with its status. GitHub's rate limit comes
 * back with the headers saying when it lifts: a 429, or a 403 with no requests remaining or a `Retry-After`, as
 * GitHub documents; any other 403 is a refusal.
 */
export async function issuesPage(
  { github }: Config,
  token: string,
  fullName: string,
  page: number,
): Promise<
  | { kind: "page"; issues: IssueOnGitHub[]; more: boolean }
  | { kind: "refused"; status: number }
  | RateLimited
> {
  const url = under(github.apiUrl, `${repoPath(fullName)}/issues`);
  url.searchParams.set("state", "all");
  url.searchParams.set("sort", "created");
  url.searchParams.set("direction", "asc");
  url.searchParams.set("per_page", "100");
  url.searchParams.set("page", String(page));
  const response = await call(url, { headers: { authorization: `Bearer ${token}` } });
  const limited = rateLimitOf(response);
  if (limited) return limited;
  if (response.status === 403 || response.status === 404 || response.status === 410) return { kind: "refused", status: response.status };
  const issues = await jsonOf<IssueOnGitHub[]>(response, "The issues list");
  if (!Array.isArray(issues)) throw unavailable("The issues list answered something other than a list");
  return { kind: "page", issues, more: /rel="next"/.test(response.headers.get("link") ?? "") };
}

/**
 * A page of an issue's Comments, oldest first, 100 at a time. A rate limit or a refusal answers as `issuesPage`'s does.
 */
export async function issueCommentsPage(
  { github }: Config,
  token: string,
  fullName: string,
  number: number,
  page: number,
): Promise<
  | { kind: "page"; comments: IssueCommentOnGitHub[]; more: boolean }
  | { kind: "refused"; status: number }
  | RateLimited
> {
  const url = under(github.apiUrl, `${repoPath(fullName)}/issues/${number}/comments`);
  url.searchParams.set("per_page", "100");
  url.searchParams.set("page", String(page));
  const response = await call(url, { headers: { authorization: `Bearer ${token}` } });
  const limited = rateLimitOf(response);
  if (limited) return limited;
  if (response.status === 403 || response.status === 404 || response.status === 410) return { kind: "refused", status: response.status };
  const comments = await jsonOf<IssueCommentOnGitHub[]>(response, "An issue's Comments");
  if (!Array.isArray(comments)) throw unavailable("An issue's Comments answered something other than a list");
  return { kind: "page", comments, more: /rel="next"/.test(response.headers.get("link") ?? "") };
}

/** The issues an issue lists as linked to it on GitHub: its sub-issues, or the issues it is blocked by. */
export type IssueLinks = "sub_issues" | "dependencies/blocked_by";

/** A linked issue as GitHub lists it; only its node id matters to an import. */
export interface LinkedIssueOnGitHub {
  node_id: string;
  number: number;
}

/**
 * Every issue an issue lists as linked to it, as an installation covering its repository sees them, following GitHub's
 * pages. An issue GitHub no longer has (404 or 410) lists none; a refusal (403) and GitHub's rate limit come back as
 * `issuesPage` answers them.
 */
export async function linkedIssues(
  { github }: Config,
  token: string,
  fullName: string,
  number: number,
  links: IssueLinks,
): Promise<{ kind: "list"; issues: LinkedIssueOnGitHub[] } | { kind: "refused"; status: number } | RateLimited> {
  const first = under(github.apiUrl, `${repoPath(fullName)}/issues/${number}/${links}`);
  first.searchParams.set("per_page", "100");
  const issues: LinkedIssueOnGitHub[] = [];
  let url: URL | undefined = first;
  // GitHub caps sub-issues at 100 an issue; ten pages is well beyond what it lists.
  for (let pages = 0; url && pages < 10; pages++) {
    const response = await call(url, { headers: { authorization: `Bearer ${token}` } });
    const limited = rateLimitOf(response);
    if (limited) return limited;
    if (response.status === 404 || response.status === 410) return { kind: "list", issues };
    if (response.status === 403) return { kind: "refused", status: response.status };
    const page = await jsonOf<LinkedIssueOnGitHub[]>(response, `The issue's ${links.replace("dependencies/", "")} list`);
    if (!Array.isArray(page)) throw unavailable("A linked issues list answered something other than a list");
    issues.push(...page);
    const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
    url = next && new URL(next).origin === first.origin ? new URL(next) : undefined;
  }
  return { kind: "list", issues };
}
