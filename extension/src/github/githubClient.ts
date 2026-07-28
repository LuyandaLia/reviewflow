import * as https from 'https';
import * as http from 'http';

export interface GitHubCurrentUser {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string | null;
}

export interface GitHubRepo {
  id: number;
  full_name: string;
}

export interface GitHubPR {
  number: number;
  title: string;
  base: { sha: string };
  head: { sha: string };
}

export interface GitHubReviewComment {
  id: number;
  body: string;
  path: string;
  line: number | null;
  url: string;
}

export class GitHubApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly endpoint: string = '',
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
}

export class GitHubClient {
  private readonly apiBase: string;

  constructor(
    private readonly pat: string,
    baseUrl = 'https://github.com',
  ) {
    const origin = new URL(baseUrl).origin;
    this.apiBase = origin === 'https://github.com'
      ? 'https://api.github.com'
      : `${origin}/api/v3`;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = new URL(`${this.apiBase}${path}`);
    const bodyStr = body !== undefined ? JSON.stringify(body) : undefined;
    const isHttps = url.protocol === 'https:';
    const endpoint = `${method} ${url.origin}${url.pathname}`;

    return new Promise((resolve, reject) => {
      const options = {
        hostname: url.hostname,
        port: url.port ? parseInt(url.port) : (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: {
          Authorization: `Bearer ${this.pat}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'ReviewFlow',
          'Content-Type': 'application/json',
          ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr).toString() } : {}),
        },
      };

      const transport = isHttps ? https : (http as unknown as typeof https);
      const req = transport.request(options, (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
        res.on('end', () => {
          const sc = res.statusCode ?? 0;
          if (sc >= 200 && sc < 300) {
            try {
              resolve(JSON.parse(data) as T);
            } catch {
              resolve(data as unknown as T);
            }
          } else {
            let errMsg = `HTTP ${sc}`;
            try {
              const errBody = JSON.parse(data) as { message?: string };
              if (errBody.message) errMsg = errBody.message;
            } catch { /* ignore */ }
            console.error(`[ReviewFlow] GitHub API error — ${endpoint} → ${sc}`);
            reject(new GitHubApiError(sc, errMsg, endpoint));
          }
        });
      });

      req.on('error', reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  async getCurrentUser(): Promise<GitHubCurrentUser> {
    return this.request<GitHubCurrentUser>('GET', '/user');
  }

  async getRepo(ownerRepo: string): Promise<GitHubRepo> {
    return this.request<GitHubRepo>('GET', `/repos/${ownerRepo}`);
  }

  async getPR(ownerRepo: string, prNumber: number): Promise<GitHubPR> {
    return this.request<GitHubPR>('GET', `/repos/${ownerRepo}/pulls/${prNumber}`);
  }

  async createReviewComment(
    ownerRepo: string,
    prNumber: number,
    body: string,
    commitId: string,
    path: string,
    line: number,
  ): Promise<GitHubReviewComment> {
    return this.request<GitHubReviewComment>(
      'POST',
      `/repos/${ownerRepo}/pulls/${prNumber}/comments`,
      { body, commit_id: commitId, path, line, side: 'RIGHT' },
    );
  }

  async createIssueComment(
    ownerRepo: string,
    prNumber: number,
    body: string,
  ): Promise<{ id: number }> {
    return this.request<{ id: number }>(
      'POST',
      `/repos/${ownerRepo}/issues/${prNumber}/comments`,
      { body },
    );
  }

  async publishComment(
    ownerRepo: string,
    prNumber: number,
    body: string,
    commitId: string,
    path: string,
    line: number,
  ): Promise<{ commentId: number; isInline: boolean }> {
    try {
      const comment = await this.createReviewComment(ownerRepo, prNumber, body, commitId, path, line);
      return { commentId: comment.id, isInline: true };
    } catch (err) {
      if (!(err instanceof GitHubApiError && err.status === 422)) throw err;
      // Line not in diff — fall through to general issue comment
    }
    const comment = await this.createIssueComment(ownerRepo, prNumber, body);
    return { commentId: comment.id, isInline: false };
  }

  async reviewCommentExists(ownerRepo: string, commentId: number): Promise<boolean> {
    try {
      await this.request('GET', `/repos/${ownerRepo}/pulls/comments/${commentId}`);
      return true;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return false;
      throw err;
    }
  }
}
