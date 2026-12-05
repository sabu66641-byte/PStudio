"""Safe Python source validation and CPython bytecode artifact adapter.

The adapter parses and compiles source but never executes user-authored Python.
"""
import ast
import base64
import importlib.util
import marshal
import re
import struct
import sys


MAX_PYTHON_SOURCE_BYTES = 128 * 1024
MAX_PYTHON_AST_NODES = 25000
MAX_PYTHON_AST_DEPTH = 128


def _safe_filename(filename):
    value = str(filename or "main.py").replace("\\", "/").rsplit("/", 1)[-1]
    value = re.sub(r"[^A-Za-z0-9_.-]", "_", value)[:128]
    return value if value.lower().endswith(".py") else "main.py"


def _utf16_column(line, one_based_offset):
    offset = max(0, int(one_based_offset or 1) - 1)
    return len(line[:offset].encode("utf-16-le")) // 2


def analyze_python_source(source, filename="main.py"):
    if not isinstance(source, str):
        raise TypeError("Python source must be a string.")
    if len(source.encode("utf-8")) > MAX_PYTHON_SOURCE_BYTES:
        return [{
            "range": {"start": {"line": 0, "character": 0},
                      "end": {"line": 0, "character": 1}},
            "severity": 1, "code": "PY0003", "source": "python",
            "message": "Python source exceeds the 128 KiB analysis limit.",
        }]
    safe_name = _safe_filename(filename)
    try:
        tree = ast.parse(source, filename=safe_name, mode="exec", type_comments=True)
        pending = [(tree, 0)]
        count = 0
        while pending:
            node, depth = pending.pop()
            count += 1
            if count > MAX_PYTHON_AST_NODES:
                raise ValueError("Python AST node count exceeds the 25000 node limit.")
            if depth > MAX_PYTHON_AST_DEPTH:
                raise ValueError("Python AST nesting exceeds the 128 level limit.")
            pending.extend((child, depth + 1) for child in ast.iter_child_nodes(node))
        return []
    except SyntaxError as error:
        line_number = max(1, int(error.lineno or 1))
        source_lines = source.splitlines()
        line_text = source_lines[line_number - 1] if line_number <= len(source_lines) else ""
        start_column = _utf16_column(line_text, error.offset or 1)
        end_column = _utf16_column(line_text, error.end_offset or (error.offset or 1) + 1)
        if end_column <= start_column:
            end_column = start_column + 1
        return [{
            "range": {
                "start": {"line": line_number - 1, "character": start_column},
                "end": {"line": line_number - 1, "character": end_column},
            },
            "severity": 1,
            "code": "PY0001",
            "source": "python",
            "message": error.msg or "Invalid Python syntax.",
        }]
    except (ValueError, RecursionError) as error:
        return [{
            "range": {"start": {"line": 0, "character": 0},
                      "end": {"line": 0, "character": 1}},
            "severity": 1,
            "code": "PY0002",
            "source": "python",
            "message": str(error) or "Python source exceeds compiler limits.",
        }]


def compile_python_source(source, filename="main.py"):
    diagnostics = analyze_python_source(source, filename)
    if diagnostics:
        return {
            "success": False,
            "language": "python",
            "backend": "cpython-bytecode",
            "diagnostics": diagnostics,
        }
    safe_name = _safe_filename(filename)
    try:
        syntax_tree = ast.parse(source, filename=safe_name, mode="exec", type_comments=True)
        code_object = compile(
            syntax_tree, safe_name, "exec",
            dont_inherit=True, optimize=0,
        )
        source_bytes = source.encode('utf-8')
        # PEP 552 unchecked-hash pyc header: magic, flags, source hash.
        artifact = (
            importlib.util.MAGIC_NUMBER
            + struct.pack('<I', 3)
            + importlib.util.source_hash(source_bytes)
            + marshal.dumps(code_object)
        )
        return {
            "success": True,
            "language": "python",
            "backend": "cpython-bytecode",
            "artifact_format": "cpython-pyc-hash-v1",
            "artifact_filename": safe_name + "c",
            "python_version": ".".join(str(part) for part in sys.version_info[:3]),
            "python_magic": importlib.util.MAGIC_NUMBER.hex(),
            "requires_same_python_minor": True,
            "source_name": safe_name,
            "bytecode_base64": base64.b64encode(artifact).decode("ascii"),
            "artifact_bytes": len(artifact),
            "diagnostics": [],
            "executed": False,
        }
    except (SyntaxError, ValueError, RecursionError) as error:
        return {
            "success": False,
            "language": "python",
            "backend": "cpython-bytecode",
            "diagnostics": [{
                "range": {"start": {"line": 0, "character": 0},
                          "end": {"line": 0, "character": 1}},
                "severity": 1, "code": "PY0002", "source": "python",
                "message": str(error) or "Python bytecode compilation failed.",
            }],
        }

