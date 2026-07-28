import * as path from 'path';
import * as vscode from 'vscode';
import type { BackendClient } from '../api/backendClient';
import type { CommentUiSync } from './inlineCommentActions';
import type { RepositoryTreeProvider, ReviewSessionTreeItem } from '../providers/repositoryTreeProvider';
import { GitLabClient } from '../gitlab/gitlabClient';
import { SecretStorageService } from '../gitlab/secretStorageService';
import {
  formatGitLabError,
  getOrPromptPat,
  handleAuthError,
  getOrPromptMrIid,
  publishSingleComment,
  type ReviewerIdentity,
} from '../gitlab/publishUtils';
import { GitHubClient } from '../github/githubClient';
import {
  formatGitHubError,
  getOrPromptGitHubPat,
  getOrPromptPrNumber,
  handleGitHubAuthError,
  publishSingleGitHubComment,
} from '../github/githubUtils';

export async function publishReviewSession(
  item: ReviewSessionTreeItem,
  client: BackendClient,
  treeProvider: RepositoryTreeProvider,
  commentUi: CommentUiSync,
  secrets: SecretStorageService,
  extensionContext: vscode.ExtensionContext,
): Promise<void> {
  if (item.repo.providerType === 'github') {
    await _publishSessionToGitHub(item, client, treeProvider, commentUi, secrets, extensionContext);
  } else {
    await _publishSessionToGitLab(item, client, treeProvider, commentUi, secrets, extensionContext);
  }
}

async function _publishSessionToGitLab(
  item: ReviewSessionTreeItem,
  client: BackendClient,
  treeProvider: RepositoryTreeProvider,
  commentUi: CommentUiSync,
  secrets: SecretStorageService,
  extensionContext: vscode.ExtensionContext,
): Promise<void> {
  let comments;
  try {
    comments = await client.listSessionComments(item.session.id);
  } catch {
    vscode.window.showErrorMessage('ReviewFlow: Cannot reach backend.');
    return;
  }

  const toPublish = comments.filter((c) => c.status !== 'published');
  if (toPublish.length === 0) {
    vscode.window.showInformationMessage(
      'ReviewFlow: All comments in this session are already published.',
    );
    return;
  }

  let instances;
  try {
    instances = await client.listGitLabInstances();
  } catch {
    vscode.window.showErrorMessage('ReviewFlow: Cannot reach backend.');
    return;
  }

  const instance = instances.find((i) => i.id === item.repo.gitlabInstanceId);
  if (!instance) {
    vscode.window.showErrorMessage('ReviewFlow: GitLab instance not found for this repository.');
    return;
  }

  const pat = await getOrPromptPat(secrets, instance, client);
  if (!pat) return;

  const mrIid = await getOrPromptMrIid(item.repo, extensionContext);
  if (!mrIid) return;

  const glClient = new GitLabClient(instance.baseUrl, instance.apiPath, pat, instance.caBundlePath);

  let storedUser = await client.getInstanceUser(instance.id);
  if (!storedUser) {
    try {
      const user = await glClient.getCurrentUser();
      storedUser = await client.upsertInstanceUser(instance.id, {
        gitlabUserId: user.id,
        username: user.username,
        displayName: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
      });
    } catch {
      // Non-fatal
    }
  }
  const reviewer: ReviewerIdentity | undefined = storedUser
    ? { username: storedUser.username, email: storedUser.email, instanceOrigin: new URL(instance.baseUrl).origin }
    : undefined;
  const publishedAt = new Date().toISOString();

  let successCount = 0;
  let failCount = 0;
  let noteCount = 0;
  let authFailed = false;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `ReviewFlow: Publishing ${toPublish.length} comment(s) to MR !${mrIid}…`,
      cancellable: false,
    },
    async (progress) => {
      let project: { id: number };
      let mr: { diff_refs: { base_sha: string; head_sha: string; start_sha: string } | null };

      try {
        project = await glClient.resolveProject(item.repo.gitlabProjectPath!);
        mr = await glClient.getMR(project.id, mrIid);
      } catch (err) {
        authFailed = await handleAuthError(err, secrets, instance, client);
        if (!authFailed) {
          vscode.window.showErrorMessage(
            `ReviewFlow: Cannot connect to GitLab — ${formatGitLabError(err)}`,
          );
        }
        return;
      }

      for (let i = 0; i < toPublish.length; i++) {
        const comment = toPublish[i];
        progress.report({
          increment: (1 / toPublish.length) * 100,
          message: `${i + 1}/${toPublish.length} — ${path.basename(comment.filePath)}:${comment.lineNumber}`,
        });

        try {
          const { noteId, discussionId, isInline } = await publishSingleComment(
            comment,
            glClient,
            project.id,
            mrIid,
            mr.diff_refs,
            reviewer,
          );
          await client.updateCommentPublishStatus(
            comment.id,
            'published',
            String(noteId),
            discussionId || undefined,
            mrIid,
            storedUser?.gitlabUserId,
            storedUser?.username,
            publishedAt,
          );
          successCount++;
          if (!isInline) noteCount++;
        } catch (err) {
          const wasAuth = await handleAuthError(err, secrets, instance, client);
          if (wasAuth) {
            authFailed = true;
            for (let j = i; j < toPublish.length; j++) {
              await client.updateCommentPublishStatus(toPublish[j].id, 'failed').catch(() => {});
              failCount++;
            }
            break;
          }
          await client.updateCommentPublishStatus(comment.id, 'failed').catch(() => {});
          failCount++;
        }
      }
    },
  );

  if (!authFailed) {
    const noteSuffix = noteCount > 0
      ? ` (${noteCount} posted as general note — line no longer in diff)`
      : '';
    if (failCount === 0) {
      const msg = `ReviewFlow: Published ${successCount} comment(s) to MR !${mrIid} on ${instance.displayName}.${noteSuffix}`;
      noteCount > 0
        ? vscode.window.showWarningMessage(msg)
        : vscode.window.showInformationMessage(msg);
    } else {
      vscode.window.showWarningMessage(
        `ReviewFlow: Published ${successCount} comment(s); ${failCount} failed — right-click failed items to retry.${noteSuffix}`,
      );
    }
  }

  treeProvider.refresh();
  await commentUi.refresh();
}

async function _publishSessionToGitHub(
  item: ReviewSessionTreeItem,
  client: BackendClient,
  treeProvider: RepositoryTreeProvider,
  commentUi: CommentUiSync,
  secrets: SecretStorageService,
  extensionContext: vscode.ExtensionContext,
): Promise<void> {
  let comments;
  try {
    comments = await client.listSessionComments(item.session.id);
  } catch {
    vscode.window.showErrorMessage('ReviewFlow: Cannot reach backend.');
    return;
  }

  const toPublish = comments.filter((c) => c.status !== 'published');
  if (toPublish.length === 0) {
    vscode.window.showInformationMessage(
      'ReviewFlow: All comments in this session are already published.',
    );
    return;
  }

  let accounts;
  try {
    accounts = await client.listGitHubAccounts();
  } catch {
    vscode.window.showErrorMessage('ReviewFlow: Cannot reach backend.');
    return;
  }

  const account = accounts.find((a) => a.id === item.repo.githubAccountId);
  if (!account) {
    vscode.window.showErrorMessage('ReviewFlow: GitHub account not found for this repository.');
    return;
  }

  const pat = await getOrPromptGitHubPat(secrets, account, client);
  if (!pat) return;

  const prNumber = await getOrPromptPrNumber(item.repo, extensionContext);
  if (!prNumber) return;

  const ghClient = new GitHubClient(pat, account.baseUrl);
  const ownerRepo = item.repo.githubRepoPath!;
  const reviewer: ReviewerIdentity | undefined = account.username
    ? { username: account.username, instanceOrigin: new URL(account.baseUrl).origin }
    : undefined;
  const publishedAt = new Date().toISOString();

  let successCount = 0;
  let failCount = 0;
  let noteCount = 0;
  let authFailed = false;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `ReviewFlow: Publishing ${toPublish.length} comment(s) to PR #${prNumber}…`,
      cancellable: false,
    },
    async (progress) => {
      let headSha: string;
      try {
        const pr = await ghClient.getPR(ownerRepo, prNumber);
        headSha = pr.head.sha;
      } catch (err) {
        authFailed = await handleGitHubAuthError(err, secrets, account, client);
        if (!authFailed) {
          vscode.window.showErrorMessage(
            `ReviewFlow: Cannot connect to GitHub — ${formatGitHubError(err)}`,
          );
        }
        return;
      }

      for (let i = 0; i < toPublish.length; i++) {
        const comment = toPublish[i];
        progress.report({
          increment: (1 / toPublish.length) * 100,
          message: `${i + 1}/${toPublish.length} — ${path.basename(comment.filePath)}:${comment.lineNumber}`,
        });

        try {
          const { commentId, isInline } = await publishSingleGitHubComment(
            comment,
            ghClient,
            ownerRepo,
            prNumber,
            headSha,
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
            publishedAt,
          );
          successCount++;
          if (!isInline) noteCount++;
        } catch (err) {
          const wasAuth = await handleGitHubAuthError(err, secrets, account, client);
          if (wasAuth) {
            authFailed = true;
            for (let j = i; j < toPublish.length; j++) {
              await client.updateCommentPublishStatus(toPublish[j].id, 'failed').catch(() => {});
              failCount++;
            }
            break;
          }
          await client.updateCommentPublishStatus(comment.id, 'failed').catch(() => {});
          failCount++;
        }
      }
    },
  );

  if (!authFailed) {
    const noteSuffix = noteCount > 0
      ? ` (${noteCount} posted as general comment — line no longer in diff)`
      : '';
    if (failCount === 0) {
      const msg = `ReviewFlow: Published ${successCount} comment(s) to PR #${prNumber} on ${account.displayName}.${noteSuffix}`;
      noteCount > 0
        ? vscode.window.showWarningMessage(msg)
        : vscode.window.showInformationMessage(msg);
    } else {
      vscode.window.showWarningMessage(
        `ReviewFlow: Published ${successCount} comment(s); ${failCount} failed — right-click failed items to retry.${noteSuffix}`,
      );
    }
  }

  treeProvider.refresh();
  await commentUi.refresh();
}
