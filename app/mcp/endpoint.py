"""The ASGI app of /mcp. It answers only while the switch in Settings →
Integrations is on (app_settings); otherwise /mcp is not found, as if it did
not exist.

No MCP imports here: the server (app/mcp/server.py, which loads the SDK) is
built only once the switch is on, at start-up or on the first request after
it is turned on, so a backend with MCP off never loads the SDK."""
from contextlib import asynccontextmanager
from collections.abc import AsyncIterator, Callable

import anyio
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send


class McpEndpoint:
    """running() is entered by the app lifespan: the SDK runs requests in a
    task group that lives as long as it does. build() gives the server with
    its tools (build_server)."""

    def __init__(self, build: Callable[[], object], enabled: Callable[[], bool]):
        self.build = build
        self.enabled = enabled
        self._tasks = None
        self._starting = None
        self._manager = None

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        async with anyio.create_task_group() as tasks:
            self._tasks = tasks
            self._starting = anyio.Lock()
            try:
                if self.enabled():
                    await self._start()
                yield
            finally:
                self._tasks = None
                self._manager = None
                tasks.cancel_scope.cancel()

    async def _start(self) -> None:
        """Builds the server and runs its session manager in the task group of
        running() until it ends. Once: later calls find it running."""
        async with self._starting:
            if self._manager is not None or self._tasks is None:
                return
            # Importing the SDK takes a few hundred ms: not on the event loop.
            server = await anyio.to_thread.run_sync(self._built)
            manager = server.session_manager
            ready = anyio.Event()

            async def run() -> None:
                async with manager.run():
                    self._manager = manager
                    ready.set()
                    await anyio.sleep_forever()

            self._tasks.start_soon(run)
            await ready.wait()

    def _built(self):
        from app.mcp.server import SECURITY
        server = self.build()
        # A session manager runs once: each lifespan builds a new server.
        server.streamable_http_app(stateless_http=True, json_response=True, transport_security=SECURITY)
        return server

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self.enabled() or self._tasks is None:
            await JSONResponse({"detail": "Not Found"}, status_code=404)(scope, receive, send)
            return
        if self._manager is None:
            await self._start()
        await self._manager.handle_request(scope, receive, send)
