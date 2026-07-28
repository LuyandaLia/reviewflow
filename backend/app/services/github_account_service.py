import uuid
from datetime import datetime, timezone
from typing import Optional

import aiosqlite

from app.exceptions import (
    DuplicateGitHubAccountUrlError,
    GitHubAccountHasRepositoriesError,
    GitHubAccountNotFoundError,
)
from app.models.github_account import CreateGitHubAccountRequest, GitHubAccount


class GitHubAccountService:
    def __init__(self, db: aiosqlite.Connection) -> None:
        self._db = db

    async def create(self, req: CreateGitHubAccountRequest) -> GitHubAccount:
        now = datetime.now(timezone.utc)
        account = GitHubAccount(
            id=str(uuid.uuid4()),
            display_name=req.display_name,
            base_url=req.base_url.rstrip("/"),
            username=req.username,
            created_at=now,
            updated_at=now,
        )
        try:
            await self._db.execute(
                """
                INSERT INTO github_accounts
                    (id, display_name, base_url, username, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    account.id,
                    account.display_name,
                    account.base_url,
                    account.username,
                    account.created_at.isoformat(),
                    account.updated_at.isoformat(),
                ),
            )
            await self._db.commit()
        except aiosqlite.IntegrityError:
            raise DuplicateGitHubAccountUrlError()
        return account

    async def list_all(self) -> list[GitHubAccount]:
        async with self._db.execute(
            "SELECT * FROM github_accounts ORDER BY display_name"
        ) as cursor:
            rows = await cursor.fetchall()
        return [_row_to_account(row) for row in rows]

    async def get(self, account_id: str) -> GitHubAccount:
        async with self._db.execute(
            "SELECT * FROM github_accounts WHERE id = ?", (account_id,)
        ) as cursor:
            row = await cursor.fetchone()
        if row is None:
            raise GitHubAccountNotFoundError()
        return _row_to_account(row)

    async def update_username(self, account_id: str, username: str) -> GitHubAccount:
        account = await self.get(account_id)
        now = datetime.now(timezone.utc)
        await self._db.execute(
            "UPDATE github_accounts SET username = ?, updated_at = ? WHERE id = ?",
            (username, now.isoformat(), account_id),
        )
        await self._db.commit()
        return GitHubAccount(
            id=account.id,
            display_name=account.display_name,
            base_url=account.base_url,
            username=username,
            created_at=account.created_at,
            updated_at=now,
        )

    async def delete(self, account_id: str) -> None:
        await self.get(account_id)
        async with self._db.execute(
            "SELECT COUNT(*) FROM repositories WHERE github_account_id = ?",
            (account_id,),
        ) as cursor:
            row = await cursor.fetchone()
        count: int = row[0]
        if count > 0:
            raise GitHubAccountHasRepositoriesError(count)
        await self._db.execute("DELETE FROM github_accounts WHERE id = ?", (account_id,))
        await self._db.commit()


def _row_to_account(row: aiosqlite.Row) -> GitHubAccount:
    return GitHubAccount(
        id=row["id"],
        display_name=row["display_name"],
        base_url=row["base_url"],
        username=row["username"],
        created_at=datetime.fromisoformat(row["created_at"]),
        updated_at=datetime.fromisoformat(row["updated_at"]),
    )
