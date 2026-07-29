export interface GitLabInstance {
  id: string;
  displayName: string;
  baseUrl: string;
  apiPath: string;
  caBundlePath: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubAccount {
  id: string;
  displayName: string;
  baseUrl: string;
  username: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Repository {
  id: string;
  localPath: string;
  providerType: 'gitlab' | 'github';
  // GitLab (null for GitHub repos)
  gitlabInstanceId: string | null;
  gitlabProjectPath: string | null;
  // GitHub (null for GitLab repos)
  githubAccountId: string | null;
  githubRepoPath: string | null;
  displayName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewSession {
  id: string;
  repositoryId: string;
  name: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastSyncedAt: string | null;
}

export interface CreateGitLabInstanceInput {
  displayName: string;
  baseUrl: string;
  apiPath?: string;
  caBundlePath?: string | null;
}

export interface CreateGitHubAccountInput {
  displayName: string;
  baseUrl?: string;
  username?: string | null;
}

export interface CreateRepositoryInput {
  localPath: string;
  providerType: 'gitlab' | 'github';
  // GitLab
  gitlabInstanceId?: string | null;
  gitlabProjectPath?: string | null;
  // GitHub
  githubAccountId?: string | null;
  githubRepoPath?: string | null;
  displayName: string;
}

export interface DraftComment {
  id: string;
  repositoryId: string;
  reviewSessionId: string;
  filePath: string;
  lineNumber: number;
  endLineNumber: number | null;
  commentText: string;
  severity: string;
  status: string; // 'draft' | 'published' | 'failed'
  origin: string; // 'manual' | 'ai' | 'imported'
  // Stores the remote comment/note ID (GitLab note ID or GitHub comment ID)
  gitlabNoteId: string | null;
  // Stores the remote discussion ID (GitLab discussion ID; empty string for GitHub inline comments)
  gitlabDiscussionId: string | null;
  // Stores the MR IID (GitLab) or PR number (GitHub)
  gitlabMrIid: number | null;
  publishedByUserId: number | null;
  publishedByUsername: string | null;
  publishedAt: string | null;
  remoteAuthor: string | null;
  isResolved: boolean;
  parentNoteId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDraftCommentInput {
  reviewSessionId: string;
  filePath: string;
  lineNumber: number;
  endLineNumber?: number | null;
  commentText: string;
  severity?: string;
  origin?: string;
}

export interface UpsertImportedCommentInput {
  gitlabNoteId: string;
  gitlabDiscussionId?: string | null;
  gitlabMrIid?: number | null;
  filePath: string;
  lineNumber: number;
  endLineNumber?: number | null;
  commentText: string;
  remoteAuthor?: string | null;
  isResolved?: boolean;
  parentNoteId?: string | null;
}

export interface GitLabUser {
  gitlabInstanceId: string;
  gitlabUserId: number;
  username: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  lastVerified: string;
}

export interface UpsertGitLabUserInput {
  gitlabUserId: number;
  username: string;
  displayName: string;
  email?: string | null;
  avatarUrl?: string | null;
}
