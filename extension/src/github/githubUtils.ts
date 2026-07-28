import * as vscode from 'vscode';
import type { BackendClient } from '../api/backendClient';
import type { DraftComment, GitHubAccount, Repository } from '../models/types';
import { buildCommentBody, type ReviewerIdentity } from '../gitlab/publishUtils';
import { GitHubApiError, GitHubClient } from './githubClient';
import type { SecretStorageService } from '../gitlab/secretStorageService';

export async function getOrPromptGitHubPat(
  secrets: SecretStorageService,
  account: GitHubAccount,
  client: BackendClient,
): Promise<string | undefined> {
  const stored = await secrets.getPat(account.id);
  if (stored) {
    // Backfill username if missing
    if (!account.username) {
      try {
        const ghClient = new GitHubClient(stored, account.baseUrl);
        const user = await ghClient.getCurrentUser();
        await client.updateGitHubAccountUsername(account.id, user.login);
      } catch {
        // Non-fatal — username attribution is best-effort
      }
    }
    return stored;
  }

  const pat = await vscode.window.showInputBox({
    prompt: `Personal Access Token for ${account.displayName} (${account.baseUrl})`,
    placeHolder: 'ghp_xxxxxxxxxxxxxxxxxxxx',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? null : 'Token cannot be empty'),
  });

  if (!pat) return undefined;
  const trimmed = pat.trim();

  const ghClient = new GitHubClient(trimmed, account.baseUrl);
  let user: Awaited<ReturnType<GitHubClient['getCurrentUser']>>;
  try {
    user = await ghClient.getCurrentUser();
  } catch (err) {
    vscode.window.showErrorMessage(
      `ReviewFlow: GitHub authentication failed — ${formatGitHubError(err)}`,
    );
    return undefined;
  }

  await secrets.storePat(account.id, trimmed);

  try {
    await client.updateGitHubAccountUsername(account.id, user.login);
  } catch {
    // Non-fatal
  }

  vscode.window.showInformationMessage(`ReviewFlow: ✓ Connected as @${user.login}`);
  return trimmed;
}

export async function promptPrNumber(
  repo: Repository,
  defaultValue?: number,
): Promise<number | undefined> {
  const repoPath = repo.githubRepoPath ?? repo.displayName;
  const input = await vscode.window.showInputBox({
    prompt: `PR number or full URL for repository "${repoPath}"`,
    placeHolder: '42  or  https://github.com/owner/repo/pull/42',
    value: defaultValue ? String(defaultValue) : '',
    ignoreFocusOut: true,
  });

  if (!input) return undefined;
  const trimmed = input.trim();

  if (/^\d+$/.test(trimmed)) {
    const n = parseInt(trimmed, 10);
    if (n > 0) return n;
  }

  const urlMatch = trimmed.match(/^https?:\/\/[^/]+\/(.+?)\/pull\/(\d+)/);
  if (urlMatch) {
    const urlRepoPath = urlMatch[1];
    const prNum = parseInt(urlMatch[2], 10);

    if (repo.githubRepoPath && urlRepoPath !== repo.githubRepoPath) {
      vscode.window.showErrorMessage(
        `PR URL repository "${urlRepoPath}" does not match registered repository "${repo.githubRepoPath}".`,
      );
      return undefined;
    }

    return prNum;
  }

  vscode.window.showErrorMessage(
    'Invalid input — enter a plain PR number (e.g. 42) or a full PR URL ending in /pull/{number}.',
  );
  return undefined;
}

export async function getOrPromptPrNumber(
  repo: Repository,
  extensionContext: vscode.ExtensionContext,
): Promise<number | undefined> {
  const key = `reviewflow.lastPrNumber.${repo.id}`;
  const cached = extensionContext.globalState.get<number>(key);

  const prNumber = await promptPrNumber(repo, cached && cached > 0 ? cached : undefined);
  if (prNumber) {
    await extensionContext.globalState.update(key, prNumber);
  }
  return prNumber;
}

export interface GitHubPublishResult {
  commentId: number;
  isInline: boolean;
}

export async function publishSingleGitHubComment(
  comment: DraftComment,
  ghClient: GitHubClient,
  ownerRepo: string,
  prNumber: number,
  headSha: string,
  reviewer?: ReviewerIdentity,
): Promise<GitHubPublishResult> {
  const body = buildCommentBody(comment, reviewer);
  const result = await ghClient.publishComment(
    ownerRepo,
    prNumber,
    body,
    headSha,
    comment.filePath,
    comment.lineNumber,
  );
  return result;
}

export function formatGitHubError(err: unknown): string {
  if (err instanceof GitHubApiError) {
    const parts: string[] = [`HTTP ${err.status}`, err.message];
    if (err.endpoint) parts.push(`[${err.endpoint}]`);
    return parts.join(' — ');
  }
  return err instanceof Error ? err.message : String(err);
}

export async function handleGitHubAuthError(
  err: unknown,
  secrets: SecretStorageService,
  account: GitHubAccount,
  client?: BackendClient,
): Promise<boolean> {
  if (!(err instanceof GitHubApiError && (err.status === 401 || err.status === 403))) {
    return false;
  }

  const detail =
    err.status === 403
      ? 'Token lacks required scope or access to this repository.'
      : 'Token is invalid or expired.';

  const action = await vscode.window.showErrorMessage(
    `ReviewFlow: GitHub authentication failed for ${account.displayName}. ${detail}`,
    'Update Token',
    'Cancel',
  );

  if (action === 'Update Token') {
    await secrets.deletePat(account.id);
    if (client) {
      await getOrPromptGitHubPat(secrets, account, client);
    } else {
      vscode.window.showInformationMessage(
        'ReviewFlow: Token cleared — run Publish again to enter a new token.',
      );
    }
  }

  return true;
}
