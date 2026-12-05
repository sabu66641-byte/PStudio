import base64
import marshal
import unittest
import importlib.util

from pstudio_python_adapter import analyze_python_source, compile_python_source


class PythonBuildAdapterTests(unittest.TestCase):
    def test_valid_python_compiles_to_versioned_cpython_bytecode_without_execution(self):
        result = compile_python_source(
            "def add(a, b):\n    return a + b\n",
            "tools/math.py",
        )
        self.assertTrue(result["success"])
        self.assertEqual(result["language"], "python")
        self.assertEqual(result["backend"], "cpython-bytecode")
        self.assertTrue(result["requires_same_python_minor"])
        self.assertFalse(result["executed"])
        artifact = base64.b64decode(result["bytecode_base64"], validate=True)
        self.assertEqual(len(artifact), result["artifact_bytes"])
        self.assertEqual(artifact[:4], importlib.util.MAGIC_NUMBER)
        self.assertEqual(result["artifact_format"], "cpython-pyc-hash-v1")
        self.assertEqual(result["artifact_filename"], "math.pyc")
        self.assertEqual(artifact[8:16], importlib.util.source_hash(b"def add(a, b):\n    return a + b\n"))
        code = marshal.loads(artifact[16:])
        self.assertEqual(code.co_filename, "math.py")

    def test_python_syntax_errors_return_structured_utf16_diagnostics(self):
        diagnostics = analyze_python_source('name = "😀"\nif True print(name)\n', "main.py")
        self.assertEqual(len(diagnostics), 1)
        self.assertEqual(diagnostics[0]["code"], "PY0001")
        self.assertEqual(diagnostics[0]["range"]["start"]["line"], 1)
        self.assertGreaterEqual(diagnostics[0]["range"]["start"]["character"], 0)

    def test_python_ast_limits_are_enforced(self):
        oversized = "value = 1\n" * 9000
        diagnostics = analyze_python_source(oversized)
        self.assertTrue(diagnostics)
        self.assertEqual(diagnostics[0]["code"], "PY0002")

    def test_python_source_size_limit_is_enforced(self):
        diagnostics = analyze_python_source("#" + ("x" * 140000))
        self.assertEqual(diagnostics[0]["code"], "PY0003")

    def test_python_filename_is_reduced_to_a_safe_basename(self):
        result = compile_python_source("pass\n", "../../unsafe name.py")
        self.assertTrue(result["success"])
        self.assertEqual(result["source_name"], "unsafe_name.py")


if __name__ == "__main__":
    unittest.main()
