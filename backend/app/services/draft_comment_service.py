import uuid
from datetime import datetime, timezone

import aiosqlite

from app.exceptions import DraftCommentNotFoundError, ReviewSessionNotFoundError
from app.models.draft_comment import (
    CreateDraftCommentRequest,
    DraftComment,
    UpdateDraftCommentRequest,
    UpdatePublishStatusRequest,
    UpsertImportedCommentRequest,
)


class DraftCommentService:
    def __init__(self, db: aiosqlite.Connection) -> None:
        self._db = db

    async def create(self, req: CreateDraftCommentRequest) -> DraftComment:
        async with self._db.execute(
            "SELECT repository_id FROM review_sessions WHERE id = ?",
            (req.review_session_id,),
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise ReviewSessionNotFoundError()

        repository_id = row[0]
        now = datetime.now(timezone.utc)
        comment = DraftComment(
            id=str(uuid.uuid4()),
            repository_id=repository_id,
            review_session_id=req.review_session_id,
            file_path=req.file_path,
            line_number=req.line_number,
            end_line_number=req.end_line_number,
            comment_text=req.comment_text,
            severity=req.severity,
            status="draft",
            origin=req.origin,
            gitlab_note_id=None,
            gitlab_discussion_id=None,
            gitlab_mr_iid=None,
            published_by_user_id=None,
            published_by_username=None,
            published_at=None,
            created_at=now,
            updated_at=now,
        )
        await self._db.execute(
            """
            INSERT INTO draft_comments
                (id, repository_id, review_session_id, file_path, line_number,
                 end_line_number, comment_text, severity, status, origin,
                 gitlab_note_id, gitlab_discussion_id, gitlab_mr_iid,
                 created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                comment.id,
                comment.repository_id,
                comment.review_session_id,
                comment.file_path,
                comment.line_number,
                comment.end_line_number,
                comment.comment_text,
                comment.severity,
                comment.status,
                comment.origin,
                comment.gitlab_note_id,
                comment.gitlab_discussion_id,
                comment.gitlab_mr_iid,
                comment.created_at.isoformat(),
                comment.updated_at.isoformat(),
            ),
        )
        await self._db.commit()
        return comment

    async def list_by_repository(self, repository_id: str) -> list[DraftComment]:
        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE repository_id = ? ORDER BY file_path, line_number",
            (repository_id,),
        ) as cursor:
            rows = await cursor.fetchall()
        return [_row_to_comment(row) for row in rows]

    async def list_by_session(self, session_id: str) -> list[DraftComment]:
        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE review_session_id = ? ORDER BY file_path, line_number",
            (session_id,),
        ) as cursor:
            rows = await cursor.fetchall()
        return [_row_to_comment(row) for row in rows]

    async def update(self, comment_id: str, req: UpdateDraftCommentRequest) -> DraftComment:
        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE id = ?", (comment_id,)
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise DraftCommentNotFoundError()

        now = datetime.now(timezone.utc)
        if req.severity is not None:
            await self._db.execute(
                "UPDATE draft_comments SET comment_text = ?, severity = ?, updated_at = ? WHERE id = ?",
                (req.comment_text, req.severity, now.isoformat(), comment_id),
            )
        else:
            await self._db.execute(
                "UPDATE draft_comments SET comment_text = ?, updated_at = ? WHERE id = ?",
                (req.comment_text, now.isoformat(), comment_id),
            )
        await self._db.commit()

        updated = _row_to_comment(row)
        updated.comment_text = req.comment_text
        if req.severity is not None:
            updated.severity = req.severity
        updated.updated_at = now
        return updated

    async def update_publish_status(
        self,
        comment_id: str,
        req: UpdatePublishStatusRequest,
    ) -> DraftComment:
        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE id = ?", (comment_id,)
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise DraftCommentNotFoundError()

        now = datetime.now(timezone.utc)
        await self._db.execute(
            """
            UPDATE draft_comments
            SET status = ?, gitlab_note_id = ?, gitlab_discussion_id = ?,
                gitlab_mr_iid = ?, published_by_user_id = ?,
                published_by_username = ?, published_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                req.status,
                req.gitlab_note_id,
                req.gitlab_discussion_id,
                req.gitlab_mr_iid,
                req.published_by_user_id,
                req.published_by_username,
                req.published_at,
                now.isoformat(),
                comment_id,
            ),
        )
        await self._db.commit()

        comment = _row_to_comment(row)
        comment.status = req.status
        comment.gitlab_note_id = req.gitlab_note_id
        comment.gitlab_discussion_id = req.gitlab_discussion_id
        comment.gitlab_mr_iid = req.gitlab_mr_iid
        comment.published_by_user_id = req.published_by_user_id
        comment.published_by_username = req.published_by_username
        comment.published_at = req.published_at
        comment.updated_at = now
        return comment

    async def accept_suggestion(self, comment_id: str) -> DraftComment:
        """Convert an AI suggestion to a manual draft comment by setting origin='manual'."""
        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE id = ?", (comment_id,)
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise DraftCommentNotFoundError()

        now = datetime.now(timezone.utc)
        await self._db.execute(
            "UPDATE draft_comments SET origin = 'manual', updated_at = ? WHERE id = ?",
            (now.isoformat(), comment_id),
        )
        await self._db.commit()

        comment = _row_to_comment(row)
        comment.origin = "manual"
        comment.updated_at = now
        return comment

    async def delete(self, comment_id: str) -> None:
        async with self._db.execute(
            "SELECT id FROM draft_comments WHERE id = ?", (comment_id,)
        ) as cursor:
            if await cursor.fetchone() is None:
                raise DraftCommentNotFoundError()
        await self._db.execute("DELETE FROM draft_comments WHERE id = ?", (comment_id,))
        await self._db.commit()

    async def upsert_imported(self, req: UpsertImportedCommentRequest) -> tuple[DraftComment, bool]:
        """Insert or update a remote-imported comment.

        Returns (comment, created) where created=True means a new row was inserted.
        Only comments with origin='imported' are updated in-place; local drafts (manual/ai)
        that share a gitlab_note_id are left untouched and the existing row is returned.
        """
        async with self._db.execute(
            "SELECT repository_id FROM review_sessions WHERE id = ?",
            (req.review_session_id,),
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise ReviewSessionNotFoundError()
        repository_id = row[0]

        async with self._db.execute(
            "SELECT * FROM draft_comments WHERE review_session_id = ? AND gitlab_note_id = ?",
            (req.review_session_id, req.gitlab_note_id),
        ) as cursor:
            existing = await cursor.fetchone()

        now = datetime.now(timezone.utc)

        if existing is not None:
            comment = _row_to_comment(existing)
            # Never overwrite local drafts; only update imported copies.
            if comment.origin != "imported":
                return comment, False
            await self._db.execute(
                """
                UPDATE draft_comments
                SET comment_text = ?, is_resolved = ?, remote_author = ?,
                    gitlab_discussion_id = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    req.comment_text,
                    int(req.is_resolved),
                    req.remote_author,
                    req.gitlab_discussion_id,
                    now.isoformat(),
                    comment.id,
                ),
            )
            await self._db.commit()
            comment.comment_text = req.comment_text
            comment.is_resolved = req.is_resolved
            comment.remote_author = req.remote_author
            comment.gitlab_discussion_id = req.gitlab_discussion_id
            comment.updated_at = now
            return comment, False

        comment = DraftComment(
            id=str(uuid.uuid4()),
            repository_id=repository_id,
            review_session_id=req.review_session_id,
            file_path=req.file_path,
            line_number=req.line_number,
            end_line_number=req.end_line_number,
            comment_text=req.comment_text,
            severity="info",
            status="published",
            origin="imported",
            gitlab_note_id=req.gitlab_note_id,
            gitlab_discussion_id=req.gitlab_discussion_id,
            gitlab_mr_iid=req.gitlab_mr_iid,
            published_by_user_id=None,
            published_by_username=None,
            published_at=None,
            remote_author=req.remote_author,
            is_resolved=req.is_resolved,
            parent_note_id=req.parent_note_id,
            created_at=now,
            updated_at=now,
        )
        await self._db.execute(
            """
            INSERT INTO draft_comments
                (id, repository_id, review_session_id, file_path, line_number,
                 end_line_number, comment_text, severity, status, origin,
                 gitlab_note_id, gitlab_discussion_id, gitlab_mr_iid,
                 remote_author, is_resolved, parent_note_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                comment.id,
                comment.repository_id,
                comment.review_session_id,
                comment.file_path,
                comment.line_number,
                comment.end_line_number,
                comment.comment_text,
                comment.severity,
                comment.status,
                comment.origin,
                comment.gitlab_note_id,
                comment.gitlab_discussion_id,
                comment.gitlab_mr_iid,
                comment.remote_author,
                int(comment.is_resolved),
                comment.parent_note_id,
                comment.created_at.isoformat(),
                comment.updated_at.isoformat(),
            ),
        )
        await self._db.commit()
        return comment, True


def _row_to_comment(row: aiosqlite.Row) -> DraftComment:
    keys = row.keys() if hasattr(row, "keys") else []
    return DraftComment(
        id=row["id"],
        repository_id=row["repository_id"],
        review_session_id=row["review_session_id"],
        file_path=row["file_path"],
        line_number=row["line_number"],
        end_line_number=row["end_line_number"],
        comment_text=row["comment_text"],
        severity=row["severity"],
        status=row["status"],
        origin=row["origin"],
        gitlab_note_id=row["gitlab_note_id"],
        gitlab_discussion_id=row["gitlab_discussion_id"],
        gitlab_mr_iid=row["gitlab_mr_iid"],
        published_by_user_id=row["published_by_user_id"],
        published_by_username=row["published_by_username"],
        published_at=row["published_at"],
        remote_author=row["remote_author"] if "remote_author" in keys else None,
        is_resolved=bool(row["is_resolved"]) if "is_resolved" in keys else False,
        parent_note_id=row["parent_note_id"] if "parent_note_id" in keys else None,
        created_at=datetime.fromisoformat(row["created_at"]),
        updated_at=datetime.fromisoformat(row["updated_at"]),
    )
