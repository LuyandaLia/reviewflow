CREATE TABLE IF NOT EXISTS github_accounts (
    id           TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    base_url     TEXT NOT NULL UNIQUE DEFAULT 'https://github.com',
    username     TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
