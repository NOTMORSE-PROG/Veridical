"""Migration 0063: each format and Student Outcome set that had one program
keeps exactly that program as a link row; one that had none gets no link
(it stays offered for every program). A scratch database is migrated to 0062,
given real rows, then upgraded."""

import asyncio
import os

import asyncpg
import pytest

from alembic import command
from tests.test_schema import _admin_execute, _alembic_config, _swap_db

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_migration0063test"


@pytest.fixture()
def pre_0063_url():
    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "0062")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


async def _seed(dsn: str) -> dict[str, int]:
    conn = await asyncpg.connect(dsn)
    try:
        cs = await conn.fetchval("SELECT id FROM program ORDER BY id LIMIT 1")
        it = await conn.fetchval("SELECT id FROM program WHERE id <> $1 ORDER BY id LIMIT 1", cs)
        instructor = await conn.fetchval(
            "INSERT INTO instructor (email, display_name) VALUES ('p@demo.local', 'P') RETURNING id"
        )
        ids = {"cs": cs, "it": it}
        for key, program in (("rubric_cs", cs), ("rubric_it", it), ("rubric_none", None)):
            ids[key] = await conn.fetchval(
                "INSERT INTO rubric (instructor_id, title, source_file, program_id)"
                " VALUES ($1, $2, 'r.pdf', $3) RETURNING id",
                instructor,
                key,
                program,
            )
        for key, program in (("set_it", it), ("set_none", None)):
            ids[key] = await conn.fetchval(
                "INSERT INTO so_set (instructor_id, title, program_id)"
                " VALUES ($1, $2, $3) RETURNING id",
                instructor,
                key,
                program,
            )
        return ids
    finally:
        await conn.close()


async def _links(dsn: str, table: str, owner: str) -> set[tuple[int, int]]:
    conn = await asyncpg.connect(dsn)
    try:
        rows = await conn.fetch(f"SELECT {owner}, program_id FROM {table}")
        return {(r[0], r[1]) for r in rows}
    finally:
        await conn.close()


def test_each_single_program_becomes_one_link_and_no_program_stays_unlinked(pre_0063_url):
    ids = asyncio.run(_seed(pre_0063_url))

    command.upgrade(_alembic_config(pre_0063_url), "0063")

    assert asyncio.run(_links(pre_0063_url, "rubric_program", "rubric_id")) == {
        (ids["rubric_cs"], ids["cs"]),
        (ids["rubric_it"], ids["it"]),
    }
    assert asyncio.run(_links(pre_0063_url, "so_set_program", "so_set_id")) == {
        (ids["set_it"], ids["it"]),
    }


def test_downgrade_folds_back_to_the_lowest_program_and_upgrade_again_is_stable(pre_0063_url):
    ids = asyncio.run(_seed(pre_0063_url))
    cfg = _alembic_config(pre_0063_url)
    command.upgrade(cfg, "0063")

    async def widen():
        conn = await asyncpg.connect(pre_0063_url)
        try:
            await conn.execute(
                "INSERT INTO rubric_program VALUES ($1, $2)", ids["rubric_it"], ids["cs"]
            )
        finally:
            await conn.close()

    asyncio.run(widen())
    command.downgrade(cfg, "0062")

    async def single():
        conn = await asyncpg.connect(pre_0063_url)
        try:
            return await conn.fetchval(
                "SELECT program_id FROM rubric WHERE id = $1", ids["rubric_it"]
            )
        finally:
            await conn.close()

    assert asyncio.run(single()) == min(ids["cs"], ids["it"])
    command.upgrade(cfg, "0063")
