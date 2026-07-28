import * as vscode from 'vscode';
import { BackendError, type BackendClient } from '../api/backendClient';
import type { GitHubAccountTreeItem, RepositoryTreeProvider } from '../providers/repositoryTreeProvider';
import type { SecretStorageService } from '../gitlab/secretStorageService';

export async function removeGitHubAccount(
  item: GitHubAccountTreeItem,
  client: BackendClient,
  secrets: SecretStorageService,
  provider: RepositoryTreeProvider,
): Promise<void> {
  const confirmed = await vscode.window.showWarningMessage(
    `Remove GitHub account "${item.account.displayName}"?`,
    { modal: true },
    'Remove',
  );
  if (confirmed !== 'Remove') return;

  try {
    await client.deleteGitHubAccount(item.account.id);
    await secrets.deletePat(item.account.id);
    provider.refresh();
  } catch (err) {
    if (err instanceof BackendError && err.code === 'GITHUB_ACCOUNT_HAS_REPOSITORIES') {
      vscode.window.showErrorMessage(
        `Cannot remove account: ${err.message} Remove all repositories under it first.`,
      );
    } else {
      vscode.window.showErrorMessage(
        `Failed to remove account: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
