import * as vscode from 'vscode';
import { BackendError, type BackendClient } from '../api/backendClient';
import { GitHubClient } from '../github/githubClient';
import type { SecretStorageService } from '../gitlab/secretStorageService';
import type { RepositoryTreeProvider } from '../providers/repositoryTreeProvider';

function deriveAccountName(baseUrl: string): string {
  try {
    const hostname = new URL(baseUrl).hostname;
    if (hostname === 'github.com') return 'GitHub.com';
    const parts = hostname.split('.');
    if (parts[0].toLowerCase() === 'github' && parts.length > 2) {
      return `GitHub (${parts.slice(1).join('.')})`;
    }
    return hostname;
  } catch {
    return 'GitHub';
  }
}

export async function addGitHubAccount(
  client: BackendClient,
  secrets: SecretStorageService,
  provider: RepositoryTreeProvider,
): Promise<void> {
  // Step 1: Base URL
  const urlInput = await vscode.window.showInputBox({
    title: 'Add GitHub Account (1/2) — GitHub URL',
    prompt: 'Base URL of your GitHub instance',
    placeHolder: 'https://github.com',
    value: 'https://github.com',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v.trim()) return 'URL is required.';
      try {
        new URL(v.trim());
        return undefined;
      } catch {
        return 'Enter a valid URL (e.g. https://github.com or https://github.example.com).';
      }
    },
  });
  if (urlInput === undefined) return;
  const baseUrl = urlInput.trim().replace(/\/$/, '');

  // Step 2: PAT
  const patInput = await vscode.window.showInputBox({
    title: 'Add GitHub Account (2/2) — Personal Access Token',
    prompt: `Token for ${baseUrl} — requires "repo" scope`,
    placeHolder: 'ghp_xxxxxxxxxxxxxxxxxxxx',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'Token is required.'),
  });
  if (patInput === undefined) return;
  const pat = patInput.trim();

  // Validate PAT
  let currentUser: Awaited<ReturnType<GitHubClient['getCurrentUser']>>;
  try {
    currentUser = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'ReviewFlow: Verifying GitHub token…',
        cancellable: false,
      },
      async () => {
        const gh = new GitHubClient(pat, baseUrl);
        return gh.getCurrentUser();
      },
    );
  } catch (err) {
    vscode.window.showErrorMessage(
      `ReviewFlow: GitHub authentication failed — ${err instanceof Error ? err.message : String(err)}`,
    );
    return;
  }

  let account: Awaited<ReturnType<BackendClient['createGitHubAccount']>>;
  try {
    account = await client.createGitHubAccount({
      displayName: deriveAccountName(baseUrl),
      baseUrl,
      username: currentUser.login,
    });
  } catch (err) {
    if (err instanceof BackendError && err.code === 'DUPLICATE_GITHUB_ACCOUNT_URL') {
      vscode.window.showErrorMessage(
        `A GitHub account with URL "${baseUrl}" is already registered.`,
      );
    } else {
      vscode.window.showErrorMessage(
        `Failed to add GitHub account: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return;
  }

  await secrets.storePat(account.id, pat);
  provider.refresh();
  vscode.window.showInformationMessage(`ReviewFlow: ✓ Connected as @${currentUser.login}.`);
}
