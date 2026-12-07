import importlib.util
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_module(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


prompt = load_module("prompt")
catalog = load_module("catalog")


class PromptTests(unittest.TestCase):
    def test_shared_cases(self):
        cases = json.loads((ROOT / "tests/prompt_cases.json").read_text(encoding="utf-8-sig"))
        for case in cases:
            with self.subTest(case=case["name"]):
                self.assertEqual(prompt.build_prompt(json.dumps(case["state"])), case["expected"])

    def test_invalid_state(self):
        for value in ["not json", "[]", '{"version":2}', '{"version":1,"selected":{}}']:
            with self.subTest(value=value), self.assertRaises((ValueError, TypeError)):
                prompt.build_prompt(value)

    def test_workflow_round_trip(self):
        workflow = json.loads((ROOT / "example_workflows/tag_picker.json").read_text(encoding="utf-8-sig"))
        node = workflow["nodes"][0]
        self.assertEqual(node["type"], "PalealloyDanbooruSelector")
        self.assertEqual(len(node["widgets_values"]), 1)
        state = json.loads(node["widgets_values"][0])
        self.assertEqual(prompt.build_prompt(json.dumps(state)), "blue eyes, long hair")


class CatalogTests(unittest.TestCase):
    def test_supplied_data_and_formatting(self):
        categories = catalog.load_catalog()
        self.assertEqual({c["source"] for c in categories}, {"json", "custom"})
        self.assertEqual(len({c["id"] for c in categories}), len(categories))
        for category in categories:
            for section in category["sections"]:
                for item in section["items"]:
                    with self.subTest(category=category["id"], tag=item["tag"]):
                        self.assertIsInstance(item["label"], str)
                        if not item["target"]:
                            state = {"version": 1, "selected": [item], "separator": "comma"}
                            self.assertIsInstance(prompt.build_prompt(json.dumps(state)), str)

    def test_group_navigation(self):
        self.assertEqual(catalog.group_target("tag_group%3Aeyes_tags"), "json/eyes_tags")
        self.assertIsNone(catalog.group_target("blue_eyes"))


if __name__ == "__main__":
    unittest.main()
