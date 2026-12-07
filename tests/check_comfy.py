"""Use the installed V3 API; isolate the unavailable host server and HTTP wrapper."""
import asyncio
import importlib.util
import json
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parents[1]))
from comfy_api.latest import io


async def main():
    routes = {}
    server_stub = types.ModuleType("server")
    server_stub.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(
        routes=types.SimpleNamespace(get=lambda path: lambda handler: routes.setdefault(path, handler))
    ))
    sys.modules["server"] = server_stub
    aiohttp_stub = types.ModuleType("aiohttp")
    aiohttp_stub.web = types.SimpleNamespace(json_response=lambda value: value)
    sys.modules["aiohttp"] = aiohttp_stub

    spec = importlib.util.spec_from_file_location(
        "danbooru_check", ROOT / "__init__.py", submodule_search_locations=[str(ROOT)]
    )
    package = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = package
    spec.loader.exec_module(package)
    extension = await package.comfy_entrypoint()
    nodes = await extension.get_node_list()
    assert len(nodes) == 1
    node = nodes[0]
    assert issubclass(node, io.ComfyNode)
    info = node.GET_NODE_INFO_V1()
    assert info["name"] == "PalealloyDanbooruSelector"
    assert node.__name__ == "DanbooruSelector"
    assert node.define_schema().display_name == "Danbooru Selector"
    assert info["output"] == ["STRING"]
    inputs = node.INPUT_TYPES()
    assert list(inputs["required"]) == ["state"]
    options = inputs["required"]["state"][1]
    assert options["socketless"] is True
    assert options["dynamicPrompts"] is False
    assert node.execute().result == ("",)
    workflow = json.loads((ROOT / "example_workflows/tag_picker.json").read_text(encoding="utf-8"))
    assert workflow["nodes"][0]["type"] == info["name"]
    assert workflow["nodes"][0]["properties"]["Node name for S&R"] == info["name"]
    assert node.execute(workflow["nodes"][0]["widgets_values"][0]).result == ("blue eyes, long hair",)
    data = await routes["/danbooru-selector/catalog"](None)
    assert {value["source"] for value in data} == {"json", "custom"}
    print("Installed V3 schema, entrypoint and direct execution OK")
    print("Catalog handler:", len(data), "categories (server/HTTP wrapper mocked)")

asyncio.run(main())
