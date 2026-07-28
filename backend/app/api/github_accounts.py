from fastapi import APIRouter, Depends, status
from fastapi.responses import Response

import aiosqlite

from app.database import get_db
from app.models.github_account import (
    CreateGitHubAccountRequest,
    GitHubAccountResponse,
    UpdateGitHubAccountUsernameRequest,
)
from app.services.github_account_service import GitHubAccountService

router = APIRouter(tags=["github-accounts"])


def _svc(db: aiosqlite.Connection = Depends(get_db)) -> GitHubAccountService:
    return GitHubAccountService(db)


@router.get("/github-accounts", response_model=list[GitHubAccountResponse])
async def list_accounts(svc: GitHubAccountService = Depends(_svc)):
    accounts = await svc.list_all()
    return [GitHubAccountResponse.from_domain(a) for a in accounts]


@router.post(
    "/github-accounts",
    response_model=GitHubAccountResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_account(
    req: CreateGitHubAccountRequest,
    svc: GitHubAccountService = Depends(_svc),
):
    account = await svc.create(req)
    return GitHubAccountResponse.from_domain(account)


@router.delete("/github-accounts/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    account_id: str,
    svc: GitHubAccountService = Depends(_svc),
):
    await svc.delete(account_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/github-accounts/{account_id}/username", response_model=GitHubAccountResponse)
async def update_username(
    account_id: str,
    req: UpdateGitHubAccountUsernameRequest,
    svc: GitHubAccountService = Depends(_svc),
):
    account = await svc.update_username(account_id, req.username)
    return GitHubAccountResponse.from_domain(account)
