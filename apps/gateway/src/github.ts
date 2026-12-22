import { mergeThreeWay } from './merge';

function validGitHubName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]+$/.test(value) && value !== '.' && value !== '..';
}

function safeGitHubWebUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') return undefined;
    if (url.port || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function githubUrl(owner: string, repo: string, suffix = ''): string {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${suffix}`;
}

export class GitHubHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitHubHttpError';
  }
}

export interface GitHubRequestOptions {
  allow404?: boolean;
  allow422?: boolean;
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch,
    private readonly apiBase = 'https://api.github.com',
  ) {}

  async request<T>(method: string, path: string, body?: unknown, options: GitHubRequestOptions = {}): Promise<T | null> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'tahrir-review-gateway',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GitHubHttpError('GitHub API request failed', 502);
    }
    if (response.status === 404 && options.allow404) return null;
    if (response.status === 422 && options.allow422) return null;
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const rawMessage =
        payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string'
          ? payload.message
          : `GitHub API returned ${response.status}`;
      const message = rawMessage.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 600);
      throw new GitHubHttpError(message || `GitHub API returned ${response.status}`, response.status === 401 || response.status === 403 ? 502 : response.status);
    }
    return payload as T;
  }
}

export interface GitHubRepo {
  name: string;
  full_name: string;
  default_branch: string;
  html_url?: string;
  fork?: boolean;
  private?: boolean;
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
}

export interface RepositoryAccess {
  canPush: boolean;
  fork: {
    owner: string;
    repo: string;
    fullName: string;
    htmlUrl?: string;
  } | null;
}

export interface ForkResult {
  owner: string;
  repo: string;
  fullName: string;
  htmlUrl?: string;
  created: boolean;
}

interface GitRef {
  ref: string;
  object: { sha: string };
}

interface GitHubPull {
  number: number;
  html_url: string;
  state: string;
  title?: string;
  base?: { ref?: string; repo?: { name?: string; owner?: { login?: string } } };
  head?: { ref?: string; sha?: string; repo?: { name?: string; owner?: { login?: string } } };
}

interface GitHubIssue {
  number: number;
  html_url: string;
}

interface GitHubContent {
  sha: string;
  content?: string;
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

export interface SubmissionFileInput {
  path: string;
  content: string;
  baseContent?: string;
  message?: string;
}

export interface CreatePrInput {
  owner: string;
  repo: string;
  login: string;
  title: string;
  body: string;
  branch: string;
  baseBranch?: string;
  files: SubmissionFileInput[];
}

export interface UpdatePrInput {
  owner: string;
  repo: string;
  login: string;
  title: string;
  body: string;
  placement: 'upstream' | 'fork';
  branch: string;
  prNumber: number;
  files: SubmissionFileInput[];
}

export interface PullPrInput {
  owner: string;
  repo: string;
  login: string;
  prNumber: number;
  paths: string[];
}

export interface PulledFile {
  path: string;
  content: string;
  sha?: string;
}

export interface PullPrResult {
  prNumber: number;
  branch: string;
  baseBranch?: string;
  headOwner: string;
  headRepo: string;
  commitSha?: string;
  files: PulledFile[];
}

export interface IssueInput {
  owner: string;
  repo: string;
  login: string;
  title: string;
  body: string;
}

export interface SubmissionResult {
  mode: 'create_pr' | 'update_pr' | 'issue';
  placement?: 'upstream' | 'fork';
  owner: string;
  repo: string;
  branch?: string;
  baseBranch?: string;
  commitSha?: string;
  prNumber?: number;
  prUrl?: string;
  issueNumber?: number;
  issueUrl?: string;
}

export class GitHubSubmissionService {
  private readonly apiBase: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly forkPollAttempts: number;

  constructor(
    private readonly fetchImpl: typeof fetch,
    apiBase = 'https://api.github.com',
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    forkPollAttempts = 5,
  ) {
    this.apiBase = apiBase;
    this.sleep = sleep;
    this.forkPollAttempts = forkPollAttempts;
  }

  private client(token: string): GitHubClient {
    return new GitHubClient(token, this.fetchImpl, this.apiBase);
  }

  private async getRepo(client: GitHubClient, owner: string, repo: string): Promise<GitHubRepo> {
    const result = await client.request<GitHubRepo>('GET', `/repos/${enc(owner)}/${enc(repo)}`);
    if (!result) throw new GitHubHttpError('Repository not found', 404);
    return result;
  }

  private forkSummary(login: string, repo: string, fork: GitHubRepo) {
    const [rawOwner, rawName] = typeof fork.full_name === 'string' ? fork.full_name.split('/') : [];
    const validFullName = validGitHubName(rawOwner) && validGitHubName(rawName);
    const owner = validFullName ? rawOwner : login;
    const name = validFullName ? rawName : repo;
    return {
      owner,
      repo: name,
      fullName: `${owner}/${name}`,
      htmlUrl: safeGitHubWebUrl(fork.html_url) ?? githubUrl(owner, name),
    };
  }

  private async ensureFork(
    client: GitHubClient,
    owner: string,
    repo: string,
    login: string,
  ): Promise<{ fork: GitHubRepo; created: boolean }> {
    const existing = await client.request<GitHubRepo>('GET', `/repos/${enc(login)}/${enc(repo)}`, undefined, { allow404: true });
    if (existing) return { fork: existing, created: false };
    try {
      await client.request('POST', `/repos/${enc(owner)}/${enc(repo)}/forks`, {});
    } catch (error) {
      if (error instanceof GitHubHttpError) {
        throw new GitHubHttpError(
          `GitHub could not create a fork (${error.message}). For private repositories authorize the gateway with the "repo" OAuth scope; for public repositories use "public_repo". Forking may also be disabled by repository policy—fork the repository on GitHub and retry.`,
          error.status,
        );
      }
      throw error;
    }
    for (let attempt = 0; attempt < this.forkPollAttempts; attempt += 1) {
      if (attempt > 0) await this.sleep(1000);
      const fork = await client.request<GitHubRepo>('GET', `/repos/${enc(login)}/${enc(repo)}`, undefined, { allow404: true });
      if (fork) return { fork, created: true };
    }
    throw new GitHubHttpError(
      'Fork creation is still in progress. Retry in a few seconds, or open GitHub and use Create fork again once it exists.',
      409,
    );
  }

  async getRepositoryAccess(token: string, input: { owner: string; repo: string; login: string }): Promise<RepositoryAccess> {
    const client = this.client(token);
    const repoInfo = await this.getRepo(client, input.owner, input.repo);
    if (repoInfo.permissions?.push) return { canPush: true, fork: null };
    const fork = await client.request<GitHubRepo>('GET', `/repos/${enc(input.login)}/${enc(input.repo)}`, undefined, { allow404: true });
    return {
      canPush: false,
      fork: fork ? this.forkSummary(input.login, input.repo, fork) : null,
    };
  }

  async createFork(token: string, input: { owner: string; repo: string; login: string }): Promise<ForkResult> {
    const client = this.client(token);
    const result = await this.ensureFork(client, input.owner, input.repo, input.login);
    return { ...this.forkSummary(input.login, input.repo, result.fork), created: result.created };
  }

  private async readFile(
    client: GitHubClient,
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<{ content: string; sha: string } | null> {
    const existing = await client.request<GitHubContent>(
      'GET',
      `/repos/${enc(owner)}/${enc(repo)}/contents/${path.split('/').map(enc).join('/')}?ref=${enc(ref)}`,
      undefined,
      { allow404: true },
    );
    if (!existing) return null;
    if (typeof existing.content !== 'string') {
      throw new GitHubHttpError(`Unable to read ${path} from ${ref}`, 502);
    }
    return {
      content: Buffer.from(existing.content, 'base64').toString('utf8'),
      sha: existing.sha,
    };
  }

  private mergeWithLatest(file: SubmissionFileInput, latestContent: string, baseLabel: string): string {
    if (file.baseContent === undefined) return file.content;
    if (latestContent === file.baseContent) return file.content;
    if (file.content === file.baseContent) return latestContent;
    const merged = mergeThreeWay(file.baseContent, latestContent, file.content);
    if (merged === null) {
      throw new GitHubHttpError(
        `The file "${file.path}" changed on ${baseLabel} since this review started and conflicts with your edits. Switch to ${baseLabel} and retry from the latest content.`,
        409,
      );
    }
    return merged;
  }

  private async putFile(
    client: GitHubClient,
    owner: string,
    repo: string,
    branch: string,
    file: SubmissionFileInput,
    content: string,
    sha: string | undefined,
    fallbackMessage: string,
  ): Promise<string | undefined> {
    const body: Record<string, unknown> = {
      message: file.message || fallbackMessage,
      content: Buffer.from(content, 'utf8').toString('base64'),
      branch,
    };
    if (sha) body.sha = sha;
    const result = await client.request<{ commit?: { sha?: string } }>(
      'PUT',
      `/repos/${enc(owner)}/${enc(repo)}/contents/${file.path.split('/').map(enc).join('/')}`,
      body,
    );
    return result?.commit?.sha;
  }

  async createPr(token: string, input: CreatePrInput): Promise<SubmissionResult> {
    const client = this.client(token);
    const repoInfo = await this.getRepo(client, input.owner, input.repo);
    let placement: 'upstream' | 'fork';
    let targetOwner: string;
    let prBase: string;

    if (repoInfo.permissions?.push) {
      placement = 'upstream';
      targetOwner = input.owner;
      prBase = input.baseBranch || repoInfo.default_branch;
    } else {
      if (input.baseBranch) throw new GitHubHttpError('Stacked PRs are not available for fork-based reviewers', 400);
      placement = 'fork';
      const { fork } = await this.ensureFork(client, input.owner, input.repo, input.login);
      targetOwner = input.login;
      prBase = fork.default_branch || repoInfo.default_branch;
      try {
        await client.request('POST', `/repos/${enc(targetOwner)}/${enc(input.repo)}/merge-upstream`, {
          branch: prBase,
        });
      } catch (error) {
        if (error instanceof GitHubHttpError) {
          throw new GitHubHttpError(
            `Could not sync ${targetOwner}/${input.repo} with upstream ${input.owner}/${input.repo} (${error.message}). Resolve the fork sync on GitHub, then retry.`,
            error.status === 404 ? 502 : error.status,
          );
        }
        throw error;
      }
    }

    const existingBranch = await client.request<GitRef>(
      'GET',
      `/repos/${enc(targetOwner)}/${enc(input.repo)}/git/ref/heads/${enc(input.branch)}`,
      undefined,
      { allow404: true },
    );
    if (existingBranch) throw new GitHubHttpError('A branch with this review name already exists', 409);

    const baseRef = await client.request<GitRef>(
      'GET',
      `/repos/${enc(targetOwner)}/${enc(input.repo)}/git/ref/heads/${enc(prBase)}`,
      undefined,
      { allow404: true },
    );
    if (!baseRef) throw new GitHubHttpError(`Base branch "${prBase}" was not found`, 400);

    const prepared: Array<{ file: SubmissionFileInput; content: string; sha?: string }> = [];
    for (const file of input.files) {
      const existing = await this.readFile(client, targetOwner, input.repo, file.path, prBase);
      prepared.push({
        file,
        content: this.mergeWithLatest(file, existing?.content ?? '', prBase),
        sha: existing?.sha,
      });
    }

    await client.request('POST', `/repos/${enc(targetOwner)}/${enc(input.repo)}/git/refs`, {
      ref: `refs/heads/${input.branch}`,
      sha: baseRef.object.sha,
    });
    let commitSha: string | undefined;
    for (const item of prepared) {
      const sha = await this.putFile(
        client,
        targetOwner,
        input.repo,
        input.branch,
        item.file,
        item.content,
        item.sha,
        input.title,
      );
      if (sha) commitSha = sha;
    }
    const head = placement === 'fork' ? `${input.login}:${input.branch}` : input.branch;
    const pr = await client.request<GitHubPull>('POST', `/repos/${enc(input.owner)}/${enc(input.repo)}/pulls`, {
      title: input.title,
      body: input.body,
      head,
      base: prBase,
      draft: true,
    });
    if (!pr) throw new GitHubHttpError('GitHub did not return a pull request', 502);
    return {
      mode: 'create_pr',
      placement,
      owner: input.owner,
      repo: input.repo,
      branch: input.branch,
      baseBranch: prBase,
      commitSha,
      prNumber: pr.number,
      prUrl: safeGitHubWebUrl(pr.html_url) ?? githubUrl(input.owner, input.repo, `/pull/${pr.number}`),
    };
  }

  async updatePr(token: string, input: UpdatePrInput): Promise<SubmissionResult> {
    const client = this.client(token);
    const repoInfo = await this.getRepo(client, input.owner, input.repo);
    const targetOwner = input.placement === 'upstream' ? input.owner : input.login;
    if (input.placement === 'upstream' && !repoInfo.permissions?.push) {
      throw new GitHubHttpError('Your GitHub account no longer has write access to this repository', 403);
    }
    if (input.placement === 'fork') {
      const fork = await client.request<GitHubRepo>('GET', `/repos/${enc(input.login)}/${enc(input.repo)}`, undefined, { allow404: true });
      if (!fork) throw new GitHubHttpError('Your fork for this repository was not found. Click Create fork once, then retry updating the PR.', 404);
    }
    const pr = await client.request<GitHubPull>(
      'GET',
      `/repos/${enc(input.owner)}/${enc(input.repo)}/pulls/${input.prNumber}`,
      undefined,
      { allow404: true },
    );
    if (!pr) throw new GitHubHttpError('Pull request not found', 404);
    if (pr.state !== 'open') throw new GitHubHttpError('This pull request is no longer open', 409);
    if (pr.head?.ref !== input.branch) throw new GitHubHttpError('This branch does not belong to the specified pull request', 403);
    const headOwner = pr.head?.repo?.owner?.login?.toLowerCase();
    const headRepo = pr.head?.repo?.name?.toLowerCase();
    if (!headOwner || !headRepo) {
      throw new GitHubHttpError('The pull request head repository is unavailable', 403);
    }
    if (headOwner !== targetOwner.toLowerCase()) {
      throw new GitHubHttpError('The pull request head does not belong to the reviewer placement', 403);
    }
    if (headRepo !== input.repo.toLowerCase()) {
      throw new GitHubHttpError('The pull request head repository does not match', 403);
    }
    const prBase = pr.base?.ref || repoInfo.default_branch;
    const prepared: Array<{ file: SubmissionFileInput; content: string; sha?: string }> = [];
    for (const file of input.files) {
      const branchFile = await this.readFile(client, targetOwner, input.repo, file.path, input.branch);
      let latestBase = '';
      if (file.baseContent !== undefined) {
        const baseFile = await this.readFile(client, input.owner, input.repo, file.path, prBase);
        latestBase = baseFile?.content ?? '';
      }
      prepared.push({
        file,
        content: this.mergeWithLatest(file, latestBase, prBase),
        sha: branchFile?.sha,
      });
    }
    let commitSha: string | undefined;
    for (const item of prepared) {
      const sha = await this.putFile(
        client,
        targetOwner,
        input.repo,
        input.branch,
        item.file,
        item.content,
        item.sha,
        input.title,
      );
      if (sha) commitSha = sha;
    }
    return {
      mode: 'update_pr',
      placement: input.placement,
      owner: input.owner,
      repo: input.repo,
      branch: input.branch,
      baseBranch: pr.base?.ref,
      commitSha,
      prNumber: pr.number,
      prUrl: safeGitHubWebUrl(pr.html_url) ?? githubUrl(input.owner, input.repo, `/pull/${pr.number}`),
    };
  }

  async pullPr(token: string, input: PullPrInput): Promise<PullPrResult> {
    const client = this.client(token);
    const pr = await client.request<GitHubPull>(
      'GET',
      `/repos/${enc(input.owner)}/${enc(input.repo)}/pulls/${input.prNumber}`,
      undefined,
      { allow404: true },
    );
    if (!pr) throw new GitHubHttpError('Pull request not found', 404);
    const branch = pr.head?.ref;
    if (!branch) throw new GitHubHttpError('Pull request has no head branch', 502);
    const headOwnerRaw = pr.head?.repo?.owner?.login;
    const headRepoRaw = pr.head?.repo?.name;
    if (!validGitHubName(headOwnerRaw) || !validGitHubName(headRepoRaw)) {
      throw new GitHubHttpError('Pull request head repository is invalid', 502);
    }
    const headOwner = headOwnerRaw;
    const headRepo = headRepoRaw;
    const files: PulledFile[] = [];
    for (const path of input.paths) {
      const content = await client.request<GitHubContent>(
        'GET',
        `/repos/${enc(headOwner)}/${enc(headRepo)}/contents/${path.split('/').map(enc).join('/')}?ref=${enc(branch)}`,
        undefined,
        { allow404: true },
      );
      if (!content) throw new GitHubHttpError(`File not found on the pull request branch: ${path}`, 404);
      if (typeof content.content !== 'string') throw new GitHubHttpError(`Unable to read ${path} from the pull request branch`, 502);
      files.push({
        path,
        content: Buffer.from(content.content, 'base64').toString('utf8'),
        sha: content.sha,
      });
    }
    return {
      prNumber: pr.number ?? input.prNumber,
      branch,
      baseBranch: pr.base?.ref,
      headOwner,
      headRepo,
      commitSha: pr.head?.sha,
      files,
    };
  }

  async createIssue(token: string, input: IssueInput): Promise<SubmissionResult> {
    const client = this.client(token);
    const issue = await client.request<GitHubIssue>('POST', `/repos/${enc(input.owner)}/${enc(input.repo)}/issues`, {
      title: input.title,
      body: input.body,
    });
    if (!issue) throw new GitHubHttpError('GitHub did not return an issue', 502);
    return {
      mode: 'issue',
      owner: input.owner,
      repo: input.repo,
      issueNumber: issue.number,
      issueUrl: safeGitHubWebUrl(issue.html_url) ?? githubUrl(input.owner, input.repo, `/issues/${issue.number}`),
    };
  }
}
