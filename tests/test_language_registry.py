import unittest

from pstudio_language_registry import (
    LanguageAdapter,
    LanguageDescriptor,
    LanguageRegistry,
    LanguageRegistryError,
)


class LanguageRegistryTests(unittest.TestCase):
    def setUp(self):
        self.registry = LanguageRegistry()
        self.registry.register(LanguageAdapter(
            LanguageDescriptor(
                language_id="ps",
                display_name="PS",
                extensions=(".ps",),
                primary=True,
                capabilities=("parse-validate", "emit-cpp17"),
            ),
            compile_source=lambda source, filename: {
                "success": True, "cpp": "int main() {}", "mode": "cpp17"
            },
        ))

    def test_ps_is_the_primary_default_language(self):
        adapter = self.registry.resolve()
        self.assertEqual(adapter.descriptor.language_id, "ps")
        self.assertTrue(adapter.descriptor.primary)

    def test_language_can_be_inferred_from_project_file_extension(self):
        adapter = self.registry.resolve(filename="Scripts/player.ps")
        self.assertEqual(adapter.descriptor.language_id, "ps")

    def test_explicit_language_and_file_extension_must_agree(self):
        with self.assertRaisesRegex(LanguageRegistryError, "一致しません"):
            self.registry.resolve(language_id="ps", filename="player.py")

    def test_trusted_adapter_can_register_an_additional_language(self):
        self.registry.register(LanguageAdapter(
            LanguageDescriptor(
                language_id="python",
                display_name="Python",
                extensions=(".py",),
                primary=False,
                capabilities=("analyze",),
                status="adapter-ready",
            ),
            compile_source=lambda source, filename: {
                "success": True, "target": "python"
            },
        ))
        adapter, result = self.registry.compile("print('ok')", "tools.py")
        self.assertEqual(adapter.descriptor.language_id, "python")
        self.assertEqual(result["target"], "python")
        self.assertEqual(
            [item["id"] for item in self.registry.public_descriptors()],
            ["ps", "python"],
        )

    def test_duplicate_language_ids_and_extensions_are_rejected(self):
        with self.assertRaisesRegex(LanguageRegistryError, "重複"):
            self.registry.register(LanguageAdapter(
                LanguageDescriptor("ps", "PS duplicate", (".ps2",), False, ())
            ))
        with self.assertRaisesRegex(LanguageRegistryError, "既に"):
            self.registry.register(LanguageAdapter(
                LanguageDescriptor("other", "Other", (".ps",), False, ())
            ))

    def test_project_files_cannot_load_unregistered_languages(self):
        with self.assertRaisesRegex(LanguageRegistryError, "未登録"):
            self.registry.resolve(language_id="arbitrary-plugin")


    def test_unknown_extension_is_not_silently_treated_as_ps(self):
        with self.assertRaisesRegex(LanguageRegistryError, "対応する言語アダプター"):
            self.registry.resolve(filename="script.py")

    def test_api_lists_ps_as_primary_and_keeps_legacy_compile_default(self):
        import app

        client = app.app.test_client()
        languages = client.get("/languages")
        self.assertEqual(languages.status_code, 200)
        payload = languages.get_json()
        self.assertEqual(payload["primary"], "ps")
        self.assertEqual(payload["languages"][0]["id"], "ps")
        self.assertTrue(payload["languages"][0]["primary"])
        python = next(item for item in payload["languages"] if item["id"] == "python")
        self.assertFalse(python["primary"])
        self.assertIn(".py", python["extensions"])
        self.assertIn("emit-cpython-bytecode", python["capabilities"])

        compiled_python = client.post("/compile", json={
            "code": "print('python build')\n",
            "language": "python",
        })
        self.assertEqual(compiled_python.status_code, 200)
        python_payload = compiled_python.get_json()
        self.assertTrue(python_payload["success"])
        self.assertEqual(python_payload["language"], "python")
        self.assertEqual(python_payload["backend"], "cpython-bytecode")
        self.assertFalse(python_payload["executed"])
        self.assertTrue(python_payload["bytecode_base64"])

        compiled = client.post("/compile", json={"code": "count = 42\nps count\n"})
        self.assertEqual(compiled.status_code, 200)
        self.assertEqual(compiled.get_json()["language"], "ps")
        self.assertEqual(compiled.get_json()["ir_version"], 1)
        self.assertGreater(compiled.get_json()["symbol_count"], 0)
        self.assertIn("cpp", compiled.get_json())

    def test_compile_api_rejects_unregistered_language_before_dispatch(self):
        import app

        response = app.app.test_client().post(
            "/compile",
            json={"code": "print('not executed')", "filename": "main.rs"},
        )
        self.assertEqual(response.status_code, 422)
        self.assertFalse(response.get_json()["success"])
        self.assertIn("available_languages", response.get_json())

    def test_unconnected_adapter_fails_closed(self):
        self.registry.register(LanguageAdapter(
            LanguageDescriptor("rust", "Rust", (".rs",), False, ())
        ))
        with self.assertRaisesRegex(LanguageRegistryError, "接続されていません"):
            self.registry.compile("fn main() {}", "main.rs")

