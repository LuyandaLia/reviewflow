import * as path from 'path';
import * as vscode from 'vscode';
import type { DraftComment, GitHubAccount, GitLabInstance, Repository, ReviewSession } from '../models/types';
import type { BackendClient } from '../api/backendClient';

export type RepositoryTreeItem =
  | InstanceTreeItem
  | GitHubAccountTreeItem
  | RepoTreeItem
  | ReviewSessionTreeItem
  | EmptySessionsItem
  | DraftCommentTreeItem
  | EmptyDraftCommentsItem;

export class InstanceTreeItem extends vscode.TreeItem {
  readonly contextValue = 'gitlabInstance';

  constructor(readonly instance: GitLabInstance) {
    super(instance.displayName, vscode.TreeItemCollapsibleState.Expanded);
    this.description = instance.baseUrl;
    this.iconPath = new vscode.ThemeIcon('server');
    this.tooltip = `${instance.displayName}\n${instance.baseUrl}${instance.apiPath}`;
  }
}

export class GitHubAccountTreeItem extends vscode.TreeItem {
  readonly contextValue = 'githubAccount';

  constructor(readonly account: GitHubAccount) {
    super(account.displayName, vscode.TreeItemCollapsibleState.Expanded);
    this.description = account.username ? `@${account.username}` : account.baseUrl;
    this.iconPath = new vscode.ThemeIcon('github');
    this.tooltip = account.username
      ? `${account.displayName}\n@${account.username}\n${account.baseUrl}`
      : `${account.displayName}\n${account.baseUrl}`;
  }
}

export class RepoTreeItem extends vscode.TreeItem {
  readonly contextValue = 'repository';

  constructor(readonly repo: Repository) {
    super(repo.displayName, vscode.TreeItemCollapsibleState.Collapsed);
    const projectPath = repo.providerType === 'github' ? repo.githubRepoPath : repo.gitlabProjectPath;
    this.description = projectPath ?? undefined;
    this.iconPath = new vscode.ThemeIcon('repo');
    this.tooltip = `${repo.displayName}\n${repo.localPath}\n${projectPath ?? ''}`;
  }
}

export class ReviewSessionTreeItem extends vscode.TreeItem {
  readonly contextValue: string;

  constructor(
    readonly session: ReviewSession,
    readonly repo: Repository,
  ) {
    super(session.name, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = session.isActive ? 'reviewSessionActive' : 'reviewSession';
    this.description = session.isActive ? '(active)' : undefined;
    this.iconPath = new vscode.ThemeIcon(session.isActive ? 'circle-filled' : 'circle-outline');

    const syncLine = session.lastSyncedAt
      ? `\nLast synced: ${new Date(session.lastSyncedAt).toLocaleString()}`
      : '\nNot yet synced';
    this.tooltip = `${session.name}${session.isActive ? ' — active' : ''}${syncLine}`;
  }
}

export class EmptySessionsItem extends vscode.TreeItem {
  readonly contextValue = 'emptySessions';

  constructor() {
    super('No review sessions', vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('info');
  }
}

export class EmptyDraftCommentsItem extends vscode.TreeItem {
  readonly contextValue = 'emptyDraftComments';

  constructor() {
    super('No draft comments', vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('info');
  }
}

export class DraftCommentTreeItem extends vscode.TreeItem {
  readonly contextValue: string;

  constructor(
    readonly comment: DraftComment,
    readonly repo: Repository,
  ) {
    const basename = comment.filePath ? path.basename(comment.filePath) : '(general)';
    const lineLabel = comment.filePath ? `:${comment.lineNumber}` : '';
    super(`${basename}${lineLabel}`, vscode.TreeItemCollapsibleState.None);
    this.description = comment.commentText.split('\n')[0];

    const provider = repo.providerType === 'github' ? 'GitHub' : 'GitLab';
    const prLabel = repo.providerType === 'github' ? `PR #${comment.gitlabMrIid}` : `MR !${comment.gitlabMrIid}`;
    let statusLabel: string;
    if (comment.origin === 'imported') {
      const author = comment.remoteAuthor ? `@${comment.remoteAuthor}` : 'remote';
      statusLabel = comment.isResolved
        ? `Resolved — imported from ${author}`
        : `Imported from ${author}`;
    } else if (comment.status === 'published') {
      statusLabel = comment.publishedByUsername
        ? `Published to ${provider} by @${comment.publishedByUsername}`
        : `Published to ${provider}${comment.gitlabMrIid ? ` (${prLabel})` : ''}`;
    } else if (comment.status === 'failed') {
      statusLabel = 'Publish failed — right-click to retry';
    } else if (comment.origin === 'ai') {
      statusLabel = 'AI Suggestion';
    } else {
      statusLabel = 'Draft';
    }

    const locationLine = comment.filePath
      ? `${comment.filePath}:${comment.lineNumber}`
      : '(no file position)';
    this.tooltip = `[${statusLabel}] ${locationLine}\n\n${comment.commentText}`;

    if (comment.origin === 'imported') {
      this.contextValue = comment.isResolved
        ? 'draftCommentImportedResolved'
        : 'draftCommentImported';
      this.iconPath = new vscode.ThemeIcon(
        comment.isResolved ? 'pass-filled' : 'cloud-download',
      );
    } else if (comment.status === 'published') {
      this.contextValue = 'draftCommentPublished';
      this.iconPath = new vscode.ThemeIcon('pass');
    } else if (comment.status === 'failed') {
      this.contextValue = 'draftCommentFailed';
      this.iconPath = new vscode.ThemeIcon('warning');
    } else if (comment.origin === 'ai') {
      this.contextValue = 'draftCommentAi';
      this.iconPath = new vscode.ThemeIcon('hubot');
    } else {
      this.contextValue = 'draftComment';
      this.iconPath = new vscode.ThemeIcon('comment');
    }

    this.command = {
      command: 'reviewflow.openDraftComment',
      title: 'Open Comment',
      arguments: [this],
    };
  }
}

export type BackendStatus = 'available' | 'unavailable';

export class RepositoryTreeProvider
  implements vscode.TreeDataProvider<RepositoryTreeItem>
{
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<RepositoryTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly _onStatusChanged = new vscode.EventEmitter<BackendStatus>();
  readonly onStatusChanged: vscode.Event<BackendStatus> = this._onStatusChanged.event;

  private _reposByProvider = new Map<string, Repository[]>();
  private _backendStatus: BackendStatus | undefined;
  private _ready = false;

  constructor(private readonly client: BackendClient) {}

  setReady(): void {
    this._ready = true;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: RepositoryTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: RepositoryTreeItem): Promise<RepositoryTreeItem[]> {
    if (element instanceof InstanceTreeItem) {
      return (this._reposByProvider.get(element.instance.id) ?? []).map(
        (r) => new RepoTreeItem(r),
      );
    }

    if (element instanceof GitHubAccountTreeItem) {
      return (this._reposByProvider.get(element.account.id) ?? []).map(
        (r) => new RepoTreeItem(r),
      );
    }

    if (element instanceof RepoTreeItem) {
      try {
        const sessions = await this.client.listReviewSessions(element.repo.id);
        if (sessions.length === 0) return [new EmptySessionsItem()];
        return sessions.map((s) => new ReviewSessionTreeItem(s, element.repo));
      } catch {
        return [new EmptySessionsItem()];
      }
    }

    if (element instanceof ReviewSessionTreeItem) {
      try {
        const comments = await this.client.listSessionComments(element.session.id);
        if (comments.length === 0) return [new EmptyDraftCommentsItem()];
        return comments.map((c) => new DraftCommentTreeItem(c, element.repo));
      } catch {
        return [new EmptyDraftCommentsItem()];
      }
    }

    // Root: fetch all instances, GitHub accounts, and repos
    try {
      const [gitlabInstances, githubAccounts, repos] = await Promise.all([
        this.client.listGitLabInstances(),
        this.client.listGitHubAccounts(),
        this.client.listRepositories(),
      ]);

      this._reposByProvider = new Map([
        ...gitlabInstances.map((i): [string, Repository[]] => [i.id, []]),
        ...githubAccounts.map((a): [string, Repository[]] => [a.id, []]),
      ]);

      for (const repo of repos) {
        const parentId = repo.providerType === 'github'
          ? repo.githubAccountId
          : repo.gitlabInstanceId;
        if (parentId) {
          this._reposByProvider.get(parentId)?.push(repo);
        }
      }

      const hasProviders = gitlabInstances.length > 0 || githubAccounts.length > 0;
      await this._applyStatus('available');
      await vscode.commands.executeCommand(
        'setContext',
        'reviewflow.hasInstances',
        hasProviders,
      );

      // Interleave GitLab instances and GitHub accounts sorted by display name
      const rootItems: RepositoryTreeItem[] = [
        ...gitlabInstances.map((i) => new InstanceTreeItem(i)),
        ...githubAccounts.map((a) => new GitHubAccountTreeItem(a)),
      ].sort((a, b) => {
        const aName = a instanceof InstanceTreeItem ? a.instance.displayName : a instanceof GitHubAccountTreeItem ? a.account.displayName : '';
        const bName = b instanceof InstanceTreeItem ? b.instance.displayName : b instanceof GitHubAccountTreeItem ? b.account.displayName : '';
        return aName.localeCompare(bName);
      });

      return rootItems;
    } catch {
      await this._applyStatus('unavailable');
      return [];
    }
  }

  private async _applyStatus(status: BackendStatus): Promise<void> {
    const previous = this._backendStatus;
    this._backendStatus = status;

    await vscode.commands.executeCommand(
      'setContext',
      'reviewflow.backendAvailable',
      status === 'available',
    );

    if (!this._ready) return;

    if (status === 'unavailable' && previous !== 'unavailable') {
      this._onStatusChanged.fire('unavailable');
    } else if (status === 'available' && previous !== 'available') {
      this._onStatusChanged.fire('available');
    }
  }
}
