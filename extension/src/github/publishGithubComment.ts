import * as vscode from 'vscode';
import type { BackendClient } from '../api/backendClient';
import type { DraftComment, Repository } from '../models/types';
import { GitHubClient } from './githubClient';
import type { SecretStorageService } from '../gitlab/secretStorageService';
import {
  formatGitHubError,
  getOrPromptGitHubPat,
  getOrPromptPrNumber,
  handleGitHubAuthError,
  publishSingleGitHubComment,
} from './githubUtils';
import type { ReviewerIdentity } from '../gitlab/publishUtils';

export async function publishCommentToGitHub(
  comment: DraftComment,
  repo: Repository,
  client: BackendClient,
  secrets: SecretStorageService,
  extensionContext: vscode.ExtensionContext,
): Promise<boolean> {
  if (comment.status === 'published') {
    vscode.window.showInformationMessage('ReviewFlow: This comment is already published.');
    return false;
  }

  let accounts;
  try {
    accounts = await client.listGitHubAccounts();
  } catch {
    vscode.window.showErrorMessage('ReviewFlow: Cannot reach backend.');
    return false;
  }

  const account = accounts.find((a) => a.id === repo.githubAccountId);
  if (!account) {
    vscode.window.showErrorMessage('ReviewFlow: GitHub account not found for this repository.');
    return false;
  }

  const pat = await getOrPromptGitHubPat(secrets, account, client);
  if (!pat) return false;

  const prNumber = await getOrPromptPrNumber(repo, extensionContext);
  if (!prNumber) return false;

  const ghClient = new GitHubClient(pat, account.baseUrl);

  const ownerRepo = repo.githubRepoPath!;
  const reviewer: ReviewerIdentity | undefined = account.username
    ? { username: account.username, instanceOrigin: new URL(account.baseUrl).origin }
    : undefined;

  let success = false;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'ReviewFlow: Publishing comment to GitHub…',
      cancellable: false,
    },
    async () => {
      try {
        const pr = await ghClient.getPR(ownerRepo, prNumber);
        const { commentId, isInline } = await publishSingleGitHubComment(
          comment,
          ghClient,
          ownerRepo,
          prNumber,
          pr.head.sha,
          reviewer,
        );

        await client.updateCommentPublishStatus(
          comment.id,
          'published',
          String(commentId),
          undefined,
          prNumber,
          undefined,
          account.username ?? undefined,
          new Date().toISOString(),
        );

        if (!isInline) {
          vscode.window.showWarningMessage(
            `ReviewFlow: Comment published to PR #${prNumber} as a general comment — the line is no longer in the diff.`,
          );
        } else {
          vscode.window.showInformationMessage(
            `ReviewFlow: Comment published to PR #${prNumber} on ${account.displayName}.`,
          );
        }
        success = true;
      } catch (err) {
        const wasAuthError = await handleGitHubAuthError(err, secrets, account, client);
        if (!wasAuthError) {
          await client.updateCommentPublishStatus(comment.id, 'failed');
          vscode.window.showErrorMessage(`ReviewFlow: Publish failed — ${formatGitHubError(err)}`);
        }
      }
    },
  );

  return success;
}
