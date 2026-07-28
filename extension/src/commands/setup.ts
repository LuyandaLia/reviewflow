import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BackendError, type BackendClient } from '../api/backendClient';
import { GitHubClient } from '../github/githubClient';
import { GitLabClient } from '../gitlab/gitlabClient';
import type { SecretStorageService } from '../gitlab/secretStorageService';
import type { RepositoryTreeProvider } from '../providers/repositoryTreeProvider';

const PROVIDERS = [
  {
    label: '$(server) GitLab',
    description: 'GitLab.com or self-hosted',
    id: 'gitlab' as const,
    supported: true,
  },
  {
    label: '$(github) GitHub',
    description: 'GitHub.com or GitHub Enterprise',
    id: 'github' as const,
    supported: true,
  },
];

interface GitRemote {
  name: string;
  url: string;
}

interface DetectedRepo {
  localPath: string;
  label: string;
  remotes: GitRemote[];
}

async function detectGitRepositories(): Promise<DetectedRepo[]> {
  try {
    const gitExt = vscode.extensions.getExtension('vscode.git');
    if (gitExt) {
      if (!gitExt.isActive) await gitExt.activate();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const api = (gitExt.exports as any).getAPI(1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const repos: any[] = api?.repositories ?? [];
      if (repos.length > 0) {
        return repos.map((r) => ({
          localPath: r.rootUri.fsPath as string,
          label: path.basename(r.rootUri.fsPath as string),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          remotes: ((r.state?.remotes ?? []) as any[]).map((rem) => ({
            name: rem.name as string,
            url: ((rem.fetchUrl ?? rem.pushUrl ?? '') as string),
          })),
        }));
      }
    }
  } catch {
    // fall through to workspace folder check
  }

  return (vscode.workspace.workspaceFolders ?? [])
    .filter((f) => fs.existsSync(path.join(f.uri.fsPath, '.git')))
    .map((f) => ({ localPath: f.uri.fsPath, label: f.name, remotes: [] }));
}

function inferProjectPath(remotes: GitRemote[], instanceHostname: string): string | undefined {
  for (const remote of remotes) {
    const url = remote.url.trim();
    const sshMatch = url.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
    if (sshMatch && sshMatch[1].toLowerCase() === instanceHostname.toLowerCase()) {
      return sshMatch[2];
    }
    try {
      const parsed = new URL(url);
      if (parsed.hostname.toLowerCase() === instanceHostname.toLowerCase()) {
        const p = parsed.pathname.replace(/^\//, '').replace(/\.git$/, '');
        if (p.includes('/')) return p;
      }
    } catch {
      // not a valid URL
    }
  }
  return undefined;
}

function deriveInstanceName(baseUrl: string, provider: 'gitlab' | 'github'): string {
  try {
    const hostname = new URL(baseUrl).hostname;
    if (provider === 'github') {
      if (hostname === 'github.com') return 'GitHub.com';
      const parts = hostname.split('.');
      if (parts[0].toLowerCase() === 'github' && parts.length > 2) {
        return `GitHub (${parts.slice(1).join('.')})`;
      }
      return hostname;
    }
    if (hostname === 'gitlab.com') return 'GitLab.com';
    const parts = hostname.split('.');
    if (parts[0].toLowerCase() === 'gitlab' && parts.length > 2) {
      return `GitLab (${parts.slice(1).join('.')})`;
    }
    return hostname;
  } catch {
    return provider === 'github' ? 'GitHub' : 'GitLab';
  }
}

function extractProjectPath(input: string): string {
  const trimmed = input.trim();
  try {
    return new URL(trimmed).pathname.replace(/^\//, '').replace(/\.git$/, '');
  } catch {
    return trimmed.replace(/\.git$/, '');
  }
}

function isProjectBot(username: string): boolean {
  return /^project_\d+_bot/.test(username);
}

/**
 * Runs the guided ReviewFlow setup wizard.
 * Returns true if setup completed successfully (at least one instance/account created/found),
 * false if the user cancelled or an unrecoverable error occurred.
 */
export async function runSetupWizard(
  client: BackendClient,
  secrets: SecretStorageService,
  treeProvider: RepositoryTreeProvider,
): Promise<boolean> {
  // ── Step 1: Provider ──────────────────────────────────────────────────────
  const providerPick = await vscode.window.showQuickPick(PROVIDERS, {
    title: 'ReviewFlow Setup (1/4) — Provider',
    placeHolder: 'Select your Git hosting provider',
    ignoreFocusOut: true,
  });
  if (!providerPick) return false;

  if (providerPick.id === 'github') {
    return _runGitHubSetup(client, secrets, treeProvider);
  }

  return _runGitLabSetup(client, secrets, treeProvider);
}

async function _runGitLabSetup(
  client: BackendClient,
  secrets: SecretStorageService,
  treeProvider: RepositoryTreeProvider,
): Promise<boolean> {
  // ── Step 2: GitLab URL ────────────────────────────────────────────────────
  const urlInput = await vscode.window.showInputBox({
    title: 'ReviewFlow Setup (2/4) — GitLab URL',
    prompt: 'Base URL of your GitLab instance',
    placeHolder: 'https://gitlab.com',
    value: 'https://gitlab.com',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v.trim()) return 'URL is required.';
      try {
        new URL(v.trim());
        return undefined;
      } catch {
        return 'Enter a valid URL (e.g. https://gitlab.com or https://gitlab.example.com).';
      }
    },
  });
  if (urlInput === undefined) return false;
  const baseUrl = urlInput.trim().replace(/\/$/, '');

  // ── Step 3: PAT + validation ──────────────────────────────────────────────
  const patInput = await vscode.window.showInputBox({
    title: 'ReviewFlow Setup (3/4) — Personal Access Token',
    prompt: `Token for ${baseUrl} — requires "api" scope`,
    placeHolder: 'glpat-xxxxxxxxxxxxxxxxxxxx',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'Token is required.'),
  });
  if (patInput === undefined) return false;
  const pat = patInput.trim();

  let currentUser: Awaited<ReturnType<GitLabClient['getCurrentUser']>>;
  try {
    currentUser = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'ReviewFlow: Verifying token…',
        cancellable: false,
      },
      async () => {
        const gl = new GitLabClient(baseUrl, '/api/v4', pat, null);
        return gl.getCurrentUser();
      },
    );
  } catch (err) {
    vscode.window.showErrorMessage(
      `ReviewFlow: Authentication failed — ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }

  const identity = isProjectBot(currentUser.username)
    ? currentUser.name
    : `@${currentUser.username}`;

  // ── Step 4: Repository discovery + selection ──────────────────────────────
  const detected = await detectGitRepositories();
  const instanceHostname = new URL(baseUrl).hostname;

  type RepoItem = vscode.QuickPickItem & {
    localPath: string;
    inferredProjectPath: string | undefined;
  };

  const repoItems: RepoItem[] = detected.map((r) => {
    const inferred = inferProjectPath(r.remotes, instanceHostname);
    return {
      label: r.label,
      description: r.localPath,
      detail: inferred
        ? `$(check) ${inferred}`
        : '$(warning) Project path unknown — you will be prompted to enter it',
      picked: !!inferred,
      localPath: r.localPath,
      inferredProjectPath: inferred,
    };
  });

  let selectedRepos: RepoItem[] = [];

  if (repoItems.length === 0) {
    vscode.window.showWarningMessage(
      'ReviewFlow: No Git repositories found in the workspace. You can add them later from the sidebar.',
    );
  } else {
    const picks = await vscode.window.showQuickPick(repoItems, {
      canPickMany: true,
      title: 'ReviewFlow Setup (4/4) — Repositories',
      placeHolder:
        'Select repositories to add (pre-selected where project path was inferred from remote)',
      ignoreFocusOut: true,
    });
    if (picks === undefined) return false;
    selectedRepos = picks;
  }

  // ── Persist: create instance ──────────────────────────────────────────────
  let instance: Awaited<ReturnType<BackendClient['createGitLabInstance']>>;
  try {
    instance = await client.createGitLabInstance({
      displayName: deriveInstanceName(baseUrl, 'gitlab'),
      baseUrl,
      caBundlePath: null,
    });
  } catch (err) {
    if (err instanceof BackendError && err.code === 'DUPLICATE_INSTANCE_URL') {
      const existing = await client.listGitLabInstances().catch(() => []);
      const found = existing.find((i) => i.baseUrl === baseUrl);
      if (!found) {
        vscode.window.showErrorMessage(
          'ReviewFlow: A GitLab instance with this URL already exists.',
        );
        return false;
      }
      instance = found;
    } else {
      vscode.window.showErrorMessage(
        `ReviewFlow: Failed to register GitLab instance — ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  await secrets.storePat(instance.id, pat);
  try {
    await client.upsertInstanceUser(instance.id, {
      gitlabUserId: currentUser.id,
      username: currentUser.username,
      displayName: currentUser.name,
      email: currentUser.email,
      avatarUrl: currentUser.avatar_url,
    });
  } catch {
    // Non-fatal
  }

  // ── Persist: create repositories ─────────────────────────────────────────
  const reposToCreate: Array<{ localPath: string; projectPath: string; displayName: string }> = [];

  for (const repo of selectedRepos) {
    let projectPath = repo.inferredProjectPath;
    if (!projectPath) {
      const input = await vscode.window.showInputBox({
        title: `GitLab project path — ${repo.label}`,
        prompt: `GitLab project path or full URL for "${repo.label}"`,
        placeHolder: 'group/my-project  or  https://gitlab.example.com/group/my-project',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const p = extractProjectPath(v);
          return p.includes('/') ? undefined : 'Enter a path like group/project or a full GitLab URL.';
        },
      });
      if (input === undefined) continue;
      projectPath = extractProjectPath(input);
    }
    reposToCreate.push({
      localPath: repo.localPath,
      projectPath,
      displayName: path.basename(projectPath),
    });
  }

  let createdCount = 0;
  for (const r of reposToCreate) {
    try {
      await client.createRepository({
        localPath: r.localPath,
        providerType: 'gitlab',
        gitlabInstanceId: instance.id,
        gitlabProjectPath: r.projectPath,
        displayName: r.displayName,
      });
      createdCount++;
    } catch (err) {
      if (
        err instanceof BackendError &&
        (err.code === 'DUPLICATE_LOCAL_PATH' || err.code === 'DUPLICATE_PROJECT')
      ) {
        createdCount++;
      } else {
        vscode.window.showWarningMessage(
          `ReviewFlow: Could not add "${r.displayName}" — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  treeProvider.refresh();

  const repoSuffix = createdCount > 0
    ? ` ${createdCount} ${createdCount === 1 ? 'repository' : 'repositories'} added.`
    : '';
  vscode.window.showInformationMessage(
    `ReviewFlow: ✓ Connected as ${identity}.${repoSuffix} Ready to review!`,
  );

  return true;
}

async function _runGitHubSetup(
  client: BackendClient,
  secrets: SecretStorageService,
  treeProvider: RepositoryTreeProvider,
): Promise<boolean> {
  // ── Step 2: GitHub URL ────────────────────────────────────────────────────
  const urlInput = await vscode.window.showInputBox({
    title: 'ReviewFlow Setup (2/4) — GitHub URL',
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
  if (urlInput === undefined) return false;
  const baseUrl = urlInput.trim().replace(/\/$/, '');

  // ── Step 3: PAT + validation ──────────────────────────────────────────────
  const patInput = await vscode.window.showInputBox({
    title: 'ReviewFlow Setup (3/4) — Personal Access Token',
    prompt: `Token for ${baseUrl} — requires "repo" scope`,
    placeHolder: 'ghp_xxxxxxxxxxxxxxxxxxxx',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'Token is required.'),
  });
  if (patInput === undefined) return false;
  const pat = patInput.trim();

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
    return false;
  }

  // ── Step 4: Repository discovery + selection ──────────────────────────────
  const detected = await detectGitRepositories();
  const instanceHostname = new URL(baseUrl).hostname;

  type RepoItem = vscode.QuickPickItem & {
    localPath: string;
    inferredRepoPath: string | undefined;
  };

  const repoItems: RepoItem[] = detected.map((r) => {
    const inferred = inferProjectPath(r.remotes, instanceHostname);
    return {
      label: r.label,
      description: r.localPath,
      detail: inferred
        ? `$(check) ${inferred}`
        : '$(warning) Repository path unknown — you will be prompted to enter it',
      picked: !!inferred,
      localPath: r.localPath,
      inferredRepoPath: inferred,
    };
  });

  let selectedRepos: RepoItem[] = [];

  if (repoItems.length === 0) {
    vscode.window.showWarningMessage(
      'ReviewFlow: No Git repositories found in the workspace. You can add them later from the sidebar.',
    );
  } else {
    const picks = await vscode.window.showQuickPick(repoItems, {
      canPickMany: true,
      title: 'ReviewFlow Setup (4/4) — Repositories',
      placeHolder: 'Select repositories to add',
      ignoreFocusOut: true,
    });
    if (picks === undefined) return false;
    selectedRepos = picks;
  }

  // ── Persist: create GitHub account ───────────────────────────────────────
  let account: Awaited<ReturnType<BackendClient['createGitHubAccount']>>;
  try {
    account = await client.createGitHubAccount({
      displayName: deriveInstanceName(baseUrl, 'github'),
      baseUrl,
      username: currentUser.login,
    });
  } catch (err) {
    if (err instanceof BackendError && err.code === 'DUPLICATE_GITHUB_ACCOUNT_URL') {
      const existing = await client.listGitHubAccounts().catch(() => []);
      const found = existing.find((a) => a.baseUrl === baseUrl);
      if (!found) {
        vscode.window.showErrorMessage(
          'ReviewFlow: A GitHub account with this URL already exists.',
        );
        return false;
      }
      account = found;
    } else {
      vscode.window.showErrorMessage(
        `ReviewFlow: Failed to register GitHub account — ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  await secrets.storePat(account.id, pat);

  // ── Persist: create repositories ─────────────────────────────────────────
  const reposToCreate: Array<{ localPath: string; repoPath: string; displayName: string }> = [];

  for (const repo of selectedRepos) {
    let repoPath = repo.inferredRepoPath;
    if (!repoPath) {
      const input = await vscode.window.showInputBox({
        title: `GitHub repository path — ${repo.label}`,
        prompt: `GitHub repository path or full URL for "${repo.label}"`,
        placeHolder: 'owner/repo  or  https://github.com/owner/repo',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const p = extractProjectPath(v);
          return p.includes('/') ? undefined : 'Enter a path like owner/repo or a full GitHub URL.';
        },
      });
      if (input === undefined) continue;
      repoPath = extractProjectPath(input);
    }
    reposToCreate.push({
      localPath: repo.localPath,
      repoPath,
      displayName: path.basename(repoPath),
    });
  }

  let createdCount = 0;
  for (const r of reposToCreate) {
    try {
      await client.createRepository({
        localPath: r.localPath,
        providerType: 'github',
        githubAccountId: account.id,
        githubRepoPath: r.repoPath,
        displayName: r.displayName,
      });
      createdCount++;
    } catch (err) {
      if (
        err instanceof BackendError &&
        (err.code === 'DUPLICATE_LOCAL_PATH' || err.code === 'DUPLICATE_PROJECT')
      ) {
        createdCount++;
      } else {
        vscode.window.showWarningMessage(
          `ReviewFlow: Could not add "${r.displayName}" — ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  treeProvider.refresh();

  const repoSuffix = createdCount > 0
    ? ` ${createdCount} ${createdCount === 1 ? 'repository' : 'repositories'} added.`
    : '';
  vscode.window.showInformationMessage(
    `ReviewFlow: ✓ Connected as @${currentUser.login}.${repoSuffix} Ready to review!`,
  );

  return true;
}
