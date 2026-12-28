"""Build the Globalping plugin ZIP for the OpenAI directory."""

import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "openai"
MANIFEST_PATH = ".codex-plugin/plugin.json"
MCP_PATH = ".mcp.json"
ICON_PATH = "assets/globalping.png"


def build_package():
    files = {name: (PACKAGE / name).read_bytes() for name in (MANIFEST_PATH, MCP_PATH, ICON_PATH)}
    manifest = json.loads(files[MANIFEST_PATH])
    version = manifest["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version):
        raise ValueError(f"Invalid plugin version: {version}")

    if manifest["mcpServers"] != f"./{MCP_PATH}":
        raise ValueError(f"mcpServers must point to ./{MCP_PATH}")
    interface = manifest["interface"]
    if any(interface[field] != f"./{ICON_PATH}" for field in ("composerIcon", "logo")):
        raise ValueError(f"composerIcon and logo must point to ./{ICON_PATH}")

    servers = json.loads(files[MCP_PATH])["mcpServers"]
    if set(servers) != {"globalping"} or servers["globalping"].get("headers"):
        raise ValueError("The package requires one Globalping server with no fixed headers")
    auth = servers["globalping"]["extensions"]["com.openai"]["auth"]
    if auth["type"] != "oauth" or auth["client"] != {"mode": "dcr"}:
        raise ValueError("The Globalping server must use OAuth with dynamic client registration")

    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    output = dist / f"globalping-openai-{version}.zip"
    with TemporaryDirectory(dir=dist) as temp_dir:
        draft = Path(temp_dir) / output.name
        with ZipFile(draft, "w") as archive:
            for name, content in files.items():
                archive.writestr(ZipInfo(name), content, compress_type=ZIP_DEFLATED)
        draft.replace(output)
    print(output.relative_to(ROOT))


if __name__ == "__main__":
    build_package()
