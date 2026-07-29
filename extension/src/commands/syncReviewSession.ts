import * as vscode from 'vscode';
import type { BackendClient } from '../api/backendClient';
import type { CommentUiSync } from './inlineCommentActions';
import type { RepositoryTreeProvider, ReviewSessionTreeItem } from '../providers/repositoryTreeProvider';
import { GitLabClient } from '../gitlab/gitlabClient';
import { GitLabSyncProvider } from '../sync/gitlabSyncProvider';
import { SecretStorageService } from '../gitlab/secretStorageService';
import { getOrPromptPat, getOrPromptMrIid, handleAuthError } from '../gitlab/publishUtils';

export async function syncReviewSession(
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

  if (item.repo.providerType === 'github') {
    vscode.window.showInformationMessage(
      'ReviewFlow: Sync is not yet supported for GitHub repositories.',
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

  const glClient = new GitLabClient(instance.baseUrl, instance.apiPath, pat, instance.caBundlePath);

  // Determine MR IID — prefer one already in use by a published comment
  const publishedWithMr = comments.find(
    (c) => c.status === 'published' && c.gitlabMrIid !== null,
  );
  const mrIid = publishedWithMr?.gitlabMrIid
    ?? await getOrPromptMrIid(item.repo, extensionContext);
  if (!mrIid) return;

  let importedCount = 0;
  let updatedCount = 0;
  let revertedCount = 0;
  let resolvedCount = 0;
  let errorCount = 0;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Syncing with GitLab…',
      cancellable: false,
    },
    async (progress) => {
      let projectId: number;
      try {
        const project = await glClient.getProject(item.repo.gitlabProjectPath!);
        projectId = project.id;
      } catch (err) {
        const wasAuth = await handleAuthError(err, secrets, instance);
        if (!wasAuth) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`ReviewFlow: Cannot connect to GitLab — ${msg}`);
        }
        return;
      }

      // Step 1: fetch all remote comments from GitLab
      progress.report({ message: 'Fetching remote comments…' });
      let remoteComments;
      try {
        const provider = new GitLabSyncProvider(glClient);
        remoteComments = await provider.fetchComments(projectId, mrIid);
      } catch (err) {
        const wasAuth = await handleAuthError(err, secrets, instance);
        if (!wasAuth) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`ReviewFlow: Failed to fetch GitLab discussions — ${msg}`);
        }
        return;
      }

      // Step 2: upsert remote comments into the backend
      progress.report({ message: `Importing ${remoteComments.length} remote comment(s)…` });
      const remoteNoteIds = new Set<string>();

      for (const rc of remoteComments) {
        remoteNoteIds.add(rc.noteId);
        // Skip remote comments that have no file/line — general MR notes with no
        // position map poorly to the editor; import them at line 1 of an empty path
        // so they are still visible in the session tree.
        const filePath = rc.filePath ?? '';
        const lineNumber = rc.lineNumber ?? 1;

        // Find existing local match
        const existing = comments.find((c) => c.gitlabNoteId === rc.noteId);
        const isNew = !existing;
        const bodyChanged = existing?.origin === 'imported' && existing.commentText !== rc.body;
        const resolvedChanged = existing?.origin === 'imported' && existing.isResolved !== rc.isResolved;

        if (!isNew && !bodyChanged && !resolvedChanged) continue;

        try {
          await client.upsertImportedComment(item.session.id, {
            gitlabNoteId: rc.noteId,
            gitlabDiscussionId: rc.discussionId,
            gitlabMrIid: rc.mrIid,
            filePath,
            lineNumber,
            endLineNumber: rc.endLineNumber,
            commentText: rc.body,
            remoteAuthor: rc.authorUsername,
            isResolved: rc.isResolved,
            parentNoteId: rc.parentNoteId,
          });

          if (isNew) {
            importedCount++;
          } else if (resolvedChanged && rc.isResolved) {
            resolvedCount++;
          } else {
            updatedCount++;
          }
        } catch {
          errorCount++;
        }
      }

      // Step 3: check published local comments — revert to draft if deleted from GitLab
      const syncable = comments.filter(
        (c) =>
          c.status === 'published' &&
          c.origin !== 'imported' &&
          c.gitlabNoteId !== null &&
          c.gitlabMrIid === mrIid,
      );

      for (const comment of syncable) {
        if (remoteNoteIds.has(comment.gitlabNoteId!)) continue;
        // Note was deleted on GitLab — reset to draft
        try {
          await client.updateCommentPublishStatus(comment.id, 'draft');
          revertedCount++;
        } catch {
          errorCount++;
        }
      }

      // Step 4: stamp sync time on the session
      try {
        await client.updateSessionSyncTime(item.session.id);
      } catch {
        // Non-fatal — sync still succeeded
      }
    },
  );

  const lines: string[] = [];
  if (importedCount > 0) lines.push(`✓ ${importedCount} comment${importedCount !== 1 ? 's' : ''} imported`);
  if (updatedCount > 0) lines.push(`✓ ${updatedCount} comment${updatedCount !== 1 ? 's' : ''} updated`);
  if (resolvedCount > 0) lines.push(`✓ ${resolvedCount} comment${resolvedCount !== 1 ? 's' : ''} resolved`);
  if (revertedCount > 0) lines.push(`↩ ${revertedCount} deleted from GitLab (reset to draft)`);
  if (errorCount > 0) lines.push(`✗ ${errorCount} error${errorCount !== 1 ? 's' : ''}`);

  const noop = importedCount === 0 && updatedCount === 0 && resolvedCount === 0 && revertedCount === 0 && errorCount === 0;
  if (noop) {
    lines.push('✓ Already up to date');
  }

  const summary = `Sync complete\n\n${lines.join('\n')}`;

  if (errorCount > 0 || revertedCount > 0) {
    vscode.window.showWarningMessage(summary);
  } else {
    vscode.window.showInformationMessage(summary);
  }

  treeProvider.refresh();
  await commentUi.refresh();
}
