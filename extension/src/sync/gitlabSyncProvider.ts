import type { GitLabClient } from '../gitlab/gitlabClient';
import type { RemoteComment, SyncProvider } from './syncProvider';

export class GitLabSyncProvider implements SyncProvider {
  constructor(private readonly client: GitLabClient) {}

  async fetchComments(projectId: number, mrIid: number): Promise<RemoteComment[]> {
    const discussions = await this.client.fetchMrDiscussions(projectId, mrIid);
    const comments: RemoteComment[] = [];

    for (const disc of discussions) {
      for (const note of disc.notes) {
        // Skip system notes (merge events, resolved markers, etc.)
        if (note.system) continue;

        const pos = note.position;
        comments.push({
          noteId: String(note.id),
          discussionId: disc.id,
          filePath: pos?.new_path ?? pos?.old_path ?? null,
          lineNumber: pos?.new_line ?? pos?.old_line ?? null,
          endLineNumber: null,
          body: note.body,
          authorUsername: note.author.username,
          isResolved: note.resolved === true,
          mrIid,
        });
      }
    }

    return comments;
  }
}
