from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


@dataclass
class Repository:
    id: str
    local_path: str
    provider_type: str  # 'gitlab' | 'github'
    gitlab_instance_id: Optional[str]
    github_account_id: Optional[str]
    gitlab_project_path: Optional[str]
    github_repo_path: Optional[str]
    display_name: str
    created_at: datetime
    updated_at: datetime


class CreateRepositoryRequest(BaseModel):
    local_path: str
    provider_type: str = "gitlab"
    gitlab_instance_id: Optional[str] = None
    github_account_id: Optional[str] = None
    gitlab_project_path: Optional[str] = None
    github_repo_path: Optional[str] = None
    display_name: str


class RepositoryResponse(BaseModel):
    id: str
    local_path: str
    provider_type: str
    gitlab_instance_id: Optional[str]
    github_account_id: Optional[str]
    gitlab_project_path: Optional[str]
    github_repo_path: Optional[str]
    display_name: str
    created_at: str
    updated_at: str

    @classmethod
    def from_domain(cls, repo: Repository) -> "RepositoryResponse":
        return cls(
            id=repo.id,
            local_path=repo.local_path,
            provider_type=repo.provider_type,
            gitlab_instance_id=repo.gitlab_instance_id,
            github_account_id=repo.github_account_id,
            gitlab_project_path=repo.gitlab_project_path,
            github_repo_path=repo.github_repo_path,
            display_name=repo.display_name,
            created_at=repo.created_at.isoformat(),
            updated_at=repo.updated_at.isoformat(),
        )
