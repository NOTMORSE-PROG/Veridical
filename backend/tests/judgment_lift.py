"""Lets older route tests keep exercising the judgment services.

The instructor routes for judging now answer 403 (the panel judges, the chair
records). Those routes and the panel's own routes share the same services, so
modules that test that shared logic through the old URLs lift the refusal for
their own run. The refusal itself is covered in test_roles_live.py.
"""

import pytest


@pytest.fixture()
def lifted_instructor_judgment():
    from app.main import app
    from app.panel.refusal import refuse_instructor_judgment

    async def allow() -> None:
        return None

    app.dependency_overrides[refuse_instructor_judgment] = allow
    yield
    app.dependency_overrides.pop(refuse_instructor_judgment, None)
