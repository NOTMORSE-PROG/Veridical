"""V-104: migration 0057 creates the comment table and removes it again.
Runs on its own scratch database so the downgrade cannot disturb other
tests. Needs a live Postgres."""

import asyncio
import os

import asyncpg
import pytest

from alembic import command

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = f"veridical_v104_migrationtest_{os.getpid()}"


@pytest.fixture(scope="module")
def scratch_url():
    from tests.test_schema import _admin_execute, _swap_db

    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    yield _swap_db(base, SCRATCH_DB)
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


def _fetch(url: str, sql: str):
    async def go():
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql)
        finally:
            await conn.close()

    return asyncio.run(go())


def _comment_table(url: str) -> dict:
    columns = {
        row["column_name"]: (row["data_type"], row["is_nullable"])
        for row in _fetch(
            url,
            "SELECT column_name, data_type, is_nullable FROM information_schema.columns"
            " WHERE table_name = 'manuscript_comment'",
        )
    }
    indexes = {
        row["indexname"]: row["indexdef"]
        for row in _fetch(
            url, "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'manuscript_comment'"
        )
    }
    foreign_keys = (
        {
            row["column"]: (row["target"], row["on_delete"])
            for row in _fetch(
                url,
                "SELECT a.attname AS column, c.confrelid::regclass::text AS target,"
                " c.confdeltype::text AS on_delete FROM pg_constraint c"
                " JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]"
                " WHERE c.conrelid = 'manuscript_comment'::regclass AND c.contype = 'f'",
            )
        }
        if columns
        else {}
    )
    return {"columns": columns, "indexes": indexes, "foreign_keys": foreign_keys}


def test_0057_upgrades_and_downgrades(scratch_url):
    from tests.test_schema import _alembic_config

    config = _alembic_config(scratch_url)
    command.upgrade(config, "0057")
    table = _comment_table(scratch_url)

    assert table["columns"] == {
        "id": ("bigint", "NO"),
        "created_at": ("timestamp with time zone", "NO"),
        "check_run_id": ("bigint", "NO"),
        "author_id": ("bigint", "YES"),
        "page": ("integer", "YES"),
        "anchor": ("jsonb", "NO"),
        "body": ("text", "NO"),
        "edited_at": ("timestamp with time zone", "YES"),
        "deleted_at": ("timestamp with time zone", "YES"),
    }
    assert "(check_run_id, page)" in table["indexes"]["ix_manuscript_comment_check_run_id_page"]
    assert "(author_id)" in table["indexes"]["ix_manuscript_comment_author_id"]
    # A comment goes with its check run ("c" = cascade) but outlives its
    # author's account ("n" = set null).
    assert table["foreign_keys"] == {
        "check_run_id": ("check_run", "c"),
        "author_id": ("instructor", "n"),
    }

    command.downgrade(config, "0052")
    assert _comment_table(scratch_url)["columns"] == {}

    command.upgrade(config, "head")
    assert _comment_table(scratch_url)["columns"]
