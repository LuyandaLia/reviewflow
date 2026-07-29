from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


@dataclass
class DraftComment:
    id: str
    repository_id: str
    review_session_id: str
    file_path: str
    line_number: int
    end_line_number: Optional[int]
    comment_text: str
    severity: str
    status: str
    origin: str  # 'manual' | 'ai' | 'imported'
    gitlab_note_id: Optional[str]
    gitlab_discussion_id: Optional[str]
    gitlab_mr_iid: Optional[int]
    published_by_user_id: Optional[int]
    published_by_username: Optional[str]
    published_at: Optional[str]
    remote_author: Optional[str]
    is_resolved: bool
    parent_note_id: Optional[str]
    created_at: datetime
    updated_at: datetime


class UpdateDraftCommentRequest(BaseModel):
    comment_text: str
    severity: Optional[str] = None


class CreateDraftCommentRequest(BaseModel):
    review_session_id: str
    file_path: str
    line_number: int
    end_line_number: Optional[int] = None
    comment_text: str
    severity: str = "info"
    origin: str = "manual"


class UpdatePublishStatusRequest(BaseModel):
    status: str
    gitlab_note_id: Optional[str] = None
    gitlab_discussion_id: Optional[str] = None
    gitlab_mr_iid: Optional[int] = None
    published_by_user_id: Optional[int] = None
    published_by_username: Optional[str] = None
    published_at: Optional[str] = None


class UpsertImportedCommentRequest(BaseModel):
    """Upsert a single comment imported from a remote provider.

    Matched by gitlab_note_id. Inserts if not found; updates comment_text,
    is_resolved, and remote_author if found and origin is 'imported'.
    Local manual/ai drafts are never overwritten.
    """
    review_session_id: str
    gitlab_note_id: str
    gitlab_discussion_id: Optional[str] = None
    gitlab_mr_iid: Optional[int] = None
    file_path: str
    line_number: int
    end_line_number: Optional[int] = None
    comment_text: str
    remote_author: Optional[str] = None
    is_resolved: bool = False
    parent_note_id: Optional[str] = None


class DraftCommentResponse(BaseModel):
    id: str
    repository_id: str
    review_session_id: str
    file_path: str
    line_number: int
    end_line_number: Optional[int]
    comment_text: str
    severity: str
    status: str
    origin: str
    gitlab_note_id: Optional[str]
    gitlab_discussion_id: Optional[str]
    gitlab_mr_iid: Optional[int]
    published_by_user_id: Optional[int]
    published_by_username: Optional[str]
    published_at: Optional[str]
    remote_author: Optional[str]
    is_resolved: bool
    parent_note_id: Optional[str]
    created_at: str
    updated_at: str

    @classmethod
    def from_domain(cls, c: DraftComment) -> "DraftCommentResponse":
        return cls(
            id=c.id,
            repository_id=c.repository_id,
            review_session_id=c.review_session_id,
            file_path=c.file_path,
            line_number=c.line_number,
            end_line_number=c.end_line_number,
            comment_text=c.comment_text,
            severity=c.severity,
            status=c.status,
            origin=c.origin,
            gitlab_note_id=c.gitlab_note_id,
            gitlab_discussion_id=c.gitlab_discussion_id,
            gitlab_mr_iid=c.gitlab_mr_iid,
            published_by_user_id=c.published_by_user_id,
            published_by_username=c.published_by_username,
            published_at=c.published_at,
            remote_author=c.remote_author,
            is_resolved=c.is_resolved,
            parent_note_id=c.parent_note_id,
            created_at=c.created_at.isoformat(),
            updated_at=c.updated_at.isoformat(),
        )
