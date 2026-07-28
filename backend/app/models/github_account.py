from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


@dataclass
class GitHubAccount:
    id: str
    display_name: str
    base_url: str
    username: Optional[str]
    created_at: datetime
    updated_at: datetime


class CreateGitHubAccountRequest(BaseModel):
    display_name: str
    base_url: str = "https://github.com"
    username: Optional[str] = None


class UpdateGitHubAccountUsernameRequest(BaseModel):
    username: str


class GitHubAccountResponse(BaseModel):
    id: str
    display_name: str
    base_url: str
    username: Optional[str]
    created_at: str
    updated_at: str

    @classmethod
    def from_domain(cls, acc: GitHubAccount) -> "GitHubAccountResponse":
        return cls(
            id=acc.id,
            display_name=acc.display_name,
            base_url=acc.base_url,
            username=acc.username,
            created_at=acc.created_at.isoformat(),
            updated_at=acc.updated_at.isoformat(),
        )
