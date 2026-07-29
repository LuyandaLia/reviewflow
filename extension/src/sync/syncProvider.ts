export interface RemoteComment {
  noteId: string;
  discussionId: string;
  parentNoteId: string | null;
  filePath: string | null;
  lineNumber: number | null;
  endLineNumber: number | null;
  body: string;
  authorUsername: string;
  isResolved: boolean;
  mrIid: number;
}

export interface SyncProvider {
  fetchComments(projectId: number, mrIid: number): Promise<RemoteComment[]>;
}
