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
                capabilities=("compile-cpp17", "analyze"),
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

    def test_unconnected_adapter_fails_closed(self):
        self.registry.register(LanguageAdapter(
            LanguageDescriptor("rust", "Rust", (".rs",), False, ())
        ))
        with self.assertRaisesRegex(LanguageRegistryError, "接続されていません"):
            self.registry.compile("fn main() {}", "main.rs")

