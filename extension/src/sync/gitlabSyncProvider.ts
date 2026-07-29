import type { GitLabClient } from '../gitlab/gitlabClient';
import type { RemoteComment, SyncProvider } from './syncProvider';

export class GitLabSyncProvider implements SyncProvider {
  constructor(private readonly client: GitLabClient) {}

  async fetchComments(projectId: number, mrIid: number): Promise<RemoteComment[]> {
    const discussions = await this.client.fetchMrDiscussions(projectId, mrIid);
    const comments: RemoteComment[] = [];

    for (const disc of discussions) {
      const realNotes = disc.notes.filter((n) => !n.system);
      if (realNotes.length === 0) continue;

      // First note in a discussion is the root; subsequent notes are replies.
      const rootNoteId = String(realNotes[0].id);

      for (let i = 0; i < realNotes.length; i++) {
        const note = realNotes[i];
        const pos = note.position;
        comments.push({
          noteId: String(note.id),
          discussionId: disc.id,
          parentNoteId: i === 0 ? null : rootNoteId,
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
