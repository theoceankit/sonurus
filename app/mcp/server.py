"""The MCP server at /mcp: Streamable HTTP without sessions, answered with
JSON. Served by McpEndpoint (app/mcp/endpoint.py), which imports this module,
and with it the SDK, only once MCP is switched on."""
from collections.abc import Callable

from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings

from app.mcp.note_tools import register_note_tools
from app.mcp.read_tools import register_read_tools
from app.services.search_service import SearchService
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.version import get_version

INSTRUCTIONS = (
    "Sonorus keeps the user's transcribed recordings on this machine. "
    "Recordings are named by recording_id; times in a recording are mm:ss or h:mm:ss."
)

# Only this machine's own names: a page of another site (Origin) or a name that
# only resolves to 127.0.0.1 (Host, DNS rebinding) is refused.
SECURITY = TransportSecuritySettings(
    enable_dns_rebinding_protection=True,
    allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*"],
    allowed_origins=["http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*"],
)


def build_server(storage: Callable[[], TranscriptStorageService],
                 memory: Callable[[], SpeakerMemoryService],
                 search: Callable[[], SearchService] | None = None) -> MCPServer:
    """The server and its tools; storage, memory and search give the services
    each call uses. search: by default one over storage and memory, as GET /search."""
    server = MCPServer("Sonorus", instructions=INSTRUCTIONS, version=get_version())
    register_read_tools(server, storage, memory, search or (lambda: SearchService(storage(), memory())))
    register_note_tools(server, storage, memory)
    return server

