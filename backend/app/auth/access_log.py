"""Keep invite tokens out of the server's access log (F9, V-100).

The invite routes carry the token in the address, and the web server writes
every address it serves to its access log. Until the link is used the token
works as a password, so the log line is rewritten to show the route without it.
"""

import logging

# The logger uvicorn writes one line per request to.
_ACCESS_LOGGER = "uvicorn.access"
_HIDDEN = "[hidden]"
# uvicorn's access record arguments are (client, method, path, http version,
# status); the path is the third.
_PATH_ARG_INDEX = 2


class _HideTokenFilter(logging.Filter):
    def __init__(self, path_prefix: str) -> None:
        super().__init__()
        self._path_prefix = path_prefix

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) > _PATH_ARG_INDEX:
            path = args[_PATH_ARG_INDEX]
            if isinstance(path, str) and path.startswith(self._path_prefix):
                hidden = self._path_prefix + _HIDDEN
                record.args = (*args[:_PATH_ARG_INDEX], hidden, *args[_PATH_ARG_INDEX + 1 :])
        return True


def hide_invite_tokens_in_access_log(path_prefix: str) -> None:
    """Install the filter once; importing the app twice must not stack it."""
    logger = logging.getLogger(_ACCESS_LOGGER)
    if not any(isinstance(existing, _HideTokenFilter) for existing in logger.filters):
        logger.addFilter(_HideTokenFilter(path_prefix))
