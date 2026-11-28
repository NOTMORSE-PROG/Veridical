"""V-099 migrations 0051 and 0052 against a scratch database that already
holds checks: the backfill gives each existing check its one rubric, the
downgrade leaves the checks as they were, and the new rubric and criterion
columns default to the behaviour every existing row already had. Same
convention as `test_migration_0035_dedup_live.py`.
"""

import asyncio
import os
from decimal import Decimal

import asyncpg
import pytest

from alembic import command
from tests.test_schema import _admin_execute, _alembic_config, _swap_db

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_migration0051test"


@pytest.fixture()
def pre_0051_url():
    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "0050")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


async def _fetch_all(dsn: str, sql: str, *args):
    conn = await asyncpg.connect(dsn)
    try:
        return await conn.fetch(sql, *args)
    finally:
        await conn.close()


async def _seed_two_checks(dsn: str) -> dict[str, int]:
    """Two rubrics and three checks (two on the first rubric, one on the
    second), as a database looks before a check could apply several."""
    conn = await asyncpg.connect(dsn)
    try:
        instructor_id = await conn.fetchval(
            "INSERT INTO instructor (email, display_name)"
            " VALUES ('rubrics-0051@demo.local', 'Migration Test') RETURNING id"
        )
        manuscript_id = await conn.fetchval(
            "INSERT INTO manuscript (instructor_id, group_label, file_ref)"
            " VALUES ($1, 'G', 'x.pdf') RETURNING id",
            instructor_id,
        )
        rubric_ids = [
            await conn.fetchval(
                "INSERT INTO rubric (instructor_id, title, source_file)"
                " VALUES ($1, $2, 'r.pdf') RETURNING id",
                instructor_id,
                title,
            )
            for title in ("Format A", "Format B")
        ]
        await conn.execute(
            "INSERT INTO criterion (rubric_id, type, text, weight, position)"
            " VALUES ($1, 'semantic', 'A criterion.', 1, 0)",
            rubric_ids[0],
        )
        run_ids = [
            await conn.fetchval(
                "INSERT INTO check_run (manuscript_id, rubric_id) VALUES ($1, $2) RETURNING id",
                manuscript_id,
                rubric_id,
            )
            for rubric_id in (rubric_ids[0], rubric_ids[0], rubric_ids[1])
        ]
        return {
            "rubric_a": rubric_ids[0],
            "rubric_b": rubric_ids[1],
            "run_1": run_ids[0],
            "run_2": run_ids[1],
            "run_3": run_ids[2],
        }
    finally:
        await conn.close()


def test_0051_upgrade_gives_every_existing_check_its_rubric_at_position_zero(pre_0051_url):
    ids = asyncio.run(_seed_two_checks(pre_0051_url))

    command.upgrade(_alembic_config(pre_0051_url), "0051")

    rows = asyncio.run(
        _fetch_all(
            pre_0051_url,
            "SELECT check_run_id, rubric_id, position FROM check_run_rubric ORDER BY check_run_id",
        )
    )
    assert [tuple(row) for row in rows] == [
        (ids["run_1"], ids["rubric_a"], 0),
        (ids["run_2"], ids["rubric_a"], 0),
        (ids["run_3"], ids["rubric_b"], 0),
    ]


def test_0051_writes_down_the_pass_mark_in_force_for_every_existing_check(
    pre_0051_url, monkeypatch
):
    """No rubric had its own pass mark before this migration, so the mark in
    force is the configured default at the time it runs. It is stored, not
    looked up later."""
    from app.config import get_settings

    asyncio.run(_seed_two_checks(pre_0051_url))
    monkeypatch.setenv("SCORING_RUBRIC_PASS_MARK_DEFAULT", "72.5")
    get_settings.cache_clear()

    command.upgrade(_alembic_config(pre_0051_url), "0051")

    rows = asyncio.run(_fetch_all(pre_0051_url, "SELECT pass_mark FROM check_run_rubric"))
    assert [row["pass_mark"] for row in rows] == [Decimal("72.50")] * 3


def test_0051_marks_every_existing_checks_rubric_as_counting_toward_readiness(pre_0051_url):
    """Each existing check had one rubric and it decided the band."""
    asyncio.run(_seed_two_checks(pre_0051_url))

    command.upgrade(_alembic_config(pre_0051_url), "0051")

    rows = asyncio.run(
        _fetch_all(pre_0051_url, "SELECT counts_toward_readiness FROM check_run_rubric")
    )
    assert [row["counts_toward_readiness"] for row in rows] == [True, True, True]


def test_0051_refuses_two_rubrics_at_the_same_position_of_one_check(pre_0051_url):
    ids = asyncio.run(_seed_two_checks(pre_0051_url))
    command.upgrade(_alembic_config(pre_0051_url), "0051")

    with pytest.raises(asyncpg.UniqueViolationError):
        asyncio.run(
            _fetch_all(
                pre_0051_url,
                "INSERT INTO check_run_rubric"
                " (check_run_id, rubric_id, position, pass_mark, counts_toward_readiness)"
                " VALUES ($1, $2, 0, 80, true)",
                ids["run_1"],
                ids["rubric_b"],
            )
        )


def test_0051_refuses_the_same_rubric_twice_on_one_check(pre_0051_url):
    ids = asyncio.run(_seed_two_checks(pre_0051_url))
    command.upgrade(_alembic_config(pre_0051_url), "0051")

    with pytest.raises(asyncpg.UniqueViolationError):
        asyncio.run(
            _fetch_all(
                pre_0051_url,
                "INSERT INTO check_run_rubric"
                " (check_run_id, rubric_id, position, pass_mark, counts_toward_readiness)"
                " VALUES ($1, $2, 1, 80, true)",
                ids["run_1"],
                ids["rubric_a"],
            )
        )


def test_0051_rows_go_when_their_check_is_deleted(pre_0051_url):
    ids = asyncio.run(_seed_two_checks(pre_0051_url))
    command.upgrade(_alembic_config(pre_0051_url), "0051")

    asyncio.run(_fetch_all(pre_0051_url, "DELETE FROM check_run WHERE id = $1", ids["run_3"]))

    remaining = asyncio.run(
        _fetch_all(pre_0051_url, "SELECT check_run_id FROM check_run_rubric ORDER BY 1")
    )
    assert [row["check_run_id"] for row in remaining] == [ids["run_1"], ids["run_2"]]


def test_0051_downgrade_drops_the_table_and_leaves_the_checks_untouched(pre_0051_url):
    ids = asyncio.run(_seed_two_checks(pre_0051_url))
    before = asyncio.run(
        _fetch_all(pre_0051_url, "SELECT id, manuscript_id, rubric_id FROM check_run ORDER BY id")
    )
    command.upgrade(_alembic_config(pre_0051_url), "0051")

    command.downgrade(_alembic_config(pre_0051_url), "0050")

    table = asyncio.run(_fetch_all(pre_0051_url, "SELECT to_regclass('check_run_rubric') AS t"))
    assert table[0]["t"] is None
    after = asyncio.run(
        _fetch_all(pre_0051_url, "SELECT id, manuscript_id, rubric_id FROM check_run ORDER BY id")
    )
    assert [tuple(row) for row in after] == [tuple(row) for row in before]
    assert {row["rubric_id"] for row in after} == {ids["rubric_a"], ids["rubric_b"]}


def test_0051_upgrade_after_a_downgrade_backfills_again(pre_0051_url):
    asyncio.run(_seed_two_checks(pre_0051_url))
    config = _alembic_config(pre_0051_url)
    command.upgrade(config, "0051")
    command.downgrade(config, "0050")

    command.upgrade(config, "0051")

    count = asyncio.run(_fetch_all(pre_0051_url, "SELECT count(*) AS n FROM check_run_rubric"))
    assert count[0]["n"] == 3


def test_0052_existing_rubrics_and_criteria_keep_their_behaviour(pre_0051_url):
    asyncio.run(_seed_two_checks(pre_0051_url))

    command.upgrade(_alembic_config(pre_0051_url), "0052")

    rubrics = asyncio.run(_fetch_all(pre_0051_url, "SELECT kind, pass_mark FROM rubric"))
    assert {(row["kind"], row["pass_mark"]) for row in rubrics} == {("general", None)}
    criteria = asyncio.run(_fetch_all(pre_0051_url, "SELECT scope FROM criterion"))
    assert [row["scope"] for row in criteria] == ["paper"]


def test_0052_downgrade_removes_only_its_own_columns(pre_0051_url):
    asyncio.run(_seed_two_checks(pre_0051_url))
    config = _alembic_config(pre_0051_url)
    command.upgrade(config, "0052")

    command.downgrade(config, "0051")

    columns = asyncio.run(
        _fetch_all(
            pre_0051_url,
            "SELECT table_name, column_name FROM information_schema.columns"
            " WHERE (table_name = 'rubric' AND column_name IN ('kind', 'pass_mark'))"
            " OR (table_name = 'criterion' AND column_name = 'scope')",
        )
    )
    assert columns == []
    kept = asyncio.run(_fetch_all(pre_0051_url, "SELECT count(*) AS n FROM check_run_rubric"))
    assert kept[0]["n"] == 3
