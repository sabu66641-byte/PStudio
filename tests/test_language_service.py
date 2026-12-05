import unittest

import app


class PsLanguageServiceTests(unittest.TestCase):
    def test_tokens_expose_utf16_source_spans(self):
        tokens = app.tokenize('ps "😀"')
        value = next(token for token in tokens if token["type"] == "STRING")
        self.assertEqual(value["column"], 4)
        self.assertEqual(value["start_column"], 3)
        self.assertEqual(value["end_column"], 7)

    def test_ast_statement_retains_source_column(self):
        tree = app.parse(app.tokenize('    value = 1\n'))
        statement = tree["body"][0]
        self.assertEqual(statement["line"], 1)
        self.assertEqual(statement["column"], 5)
        self.assertEqual(statement["start_column"], 4)

    def test_lexer_diagnostic_reports_utf16_column(self):
        with self.assertRaisesRegex(Exception, r"行 1, 列 9"):
            app.tokenize('ps "😀" @')

    def test_diagnostic_normalizer_uses_lsp_zero_based_utf16_ranges(self):
        diagnostic = app._ps_diagnostic_from_exception(
            Exception("構文エラー (行 3, 列 7): 不正な文字 '@' があります。")
        )
        self.assertEqual(diagnostic["code"], "PS0001")
        self.assertEqual(diagnostic["range"]["start"], {"line": 2, "character": 6})
        self.assertEqual(diagnostic["range"]["end"], {"line": 2, "character": 7})

    def test_analyze_endpoint_returns_empty_diagnostics_for_valid_ps(self):
        client = app.app.test_client()
        response = client.post("/analyze", json={
            "code": 'ps "valid"\n',
            "filename": "main.ps",
            "language": "ps",
        })
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertTrue(payload["success"])
        self.assertEqual(payload["diagnostics"], [])
        self.assertEqual(payload["ir_version"], 1)
        self.assertTrue(isinstance(payload["symbols"], list))
        self.assertTrue(isinstance(payload["source_map"], list))

    def test_analyze_endpoint_returns_structured_diagnostic_for_invalid_character(self):
        client = app.app.test_client()
        response = client.post("/analyze", json={
            "code": 'ps "😀" @',
            "filename": "main.ps",
            "language": "ps",
        })
        self.assertEqual(response.status_code, 200)
        diagnostic = response.get_json()["diagnostics"][0]
        self.assertEqual(diagnostic["code"], "PS0001")
        self.assertEqual(diagnostic["range"]["start"], {"line": 0, "character": 8})

    def test_ps_live_analysis_accepts_game_runtime_apis(self):
        response = app.app.test_client().post(
            "/analyze",
            json={"code": "func update(dt)\n    set_camera_2d(480, 270, 1.0)\n"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["diagnostics"], [])

    def test_analyze_endpoint_supports_python_diagnostics(self):
        response = app.app.test_client().post(
            "/analyze",
            json={"code": "if True print('bad')\n", "language": "python"},
        )
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["language"], "python")
        self.assertEqual(payload["diagnostics"][0]["code"], "PY0001")

    def test_ps_completion_includes_pstudio_2d_apis(self):
        source = "tilemap_"
        response = app.app.test_client().post(
            "/complete",
            json={"code": source, "language": "ps", "offset": len(source)},
        )
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        labels = {item["label"] for item in payload["items"]}
        self.assertIn("tilemap_set", labels)
        self.assertIn("tilemap_draw", labels)
        self.assertEqual(payload["replaceRange"], {"start": 0, "end": 8})

    def test_python_completion_exposes_builtin_names(self):
        source = "pri"
        response = app.app.test_client().post(
            "/complete",
            json={"code": source, "language": "python", "offset": 3},
        )
        self.assertEqual(response.status_code, 200)
        labels = {item["label"] for item in response.get_json()["items"]}
        self.assertIn("print", labels)

    def test_game_prepare_returns_the_same_typed_ir_annotated_ast(self):
        response = app.app.test_client().post(
            "/game/prepare",
            json={"scripts": {
                "main.ps": "let speed: float = 1.0\nfunc update(dt)\n    speed += dt\n"
            }},
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        tree = response.get_json()["scripts"]["main.ps"]
        self.assertEqual(tree["body"][0]["symbol_id"], "ps000001")
        self.assertEqual(tree["body"][1]["symbol_id"], "ps000002")

    def test_completion_rejects_unregistered_languages(self):
        response = app.app.test_client().post(
            "/complete",
            json={"code": "fn", "language": "rust", "offset": 2},
        )
        self.assertEqual(response.status_code, 422)

    def test_analyze_endpoint_rejects_non_ps_language_explicitly(self):
        response = app.app.test_client().post(
            "/analyze",
            json={"code": "fn main() {}", "language": "rust"},
        )
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
