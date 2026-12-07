import pathlib
import shutil
import subprocess
import tempfile
import unittest

import app


ROOT = pathlib.Path(__file__).resolve().parents[1]


class CompilerScopeRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.compiler = shutil.which("g++")

    def compile_and_run(self, source):
        if not self.compiler:
            self.skipTest("g++ is not installed; C++ compilation regression test skipped.")

        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)

        with tempfile.TemporaryDirectory(prefix="pstudio_scope_test_") as workdir:
            source_path = pathlib.Path(workdir) / "main.cpp"
            executable_path = pathlib.Path(workdir) / "main"
            source_path.write_text(cpp, encoding="utf-8")
            compiled = subprocess.run(
                [self.compiler, "-std=c++17", str(source_path), "-o", str(executable_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=20,
                check=False,
            )
            self.assertEqual(
                compiled.returncode,
                0,
                msg="Generated C++ failed to compile:\n" + compiled.stderr + "\n--- C++ ---\n" + cpp,
            )
            executed = subprocess.run(
                [str(executable_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                check=False,
            )
            self.assertEqual(executed.returncode, 0, msg=executed.stderr)
            return executed.stdout.strip().splitlines()

    def test_if_else_variables_are_visible_after_the_branch(self):
        output = self.compile_and_run(
            'if true\n'
            '    score = 12\n'
            'else\n'
            '    score = 30\n'
            'ps score\n'
        )
        self.assertEqual(output, ["12"])

    def test_while_body_variables_are_visible_after_the_loop(self):
        output = self.compile_and_run(
            'counter = 0\n'
            'while counter < 3\n'
            '    if counter == 1\n'
            '        branch_value = 5\n'
            '    else\n'
            '        branch_value = 7\n'
            '    counter += 1\n'
            'ps branch_value\n'
        )
        self.assertEqual(output, ["7"])

    def test_for_loop_variable_and_body_variables_remain_in_scope(self):
        output = self.compile_and_run(
            'total = 0\n'
            'for item in range(4)\n'
            '    total += item\n'
            'ps total\n'
            'ps item\n'
        )
        self.assertEqual(output, ["6", "3"])

    def test_function_branch_variables_are_visible_to_return(self):
        output = self.compile_and_run(
            'func calculate()\n'
            '    if true\n'
            '        result = 40\n'
            '    return result + 2\n'
            'ps calculate()\n'
        )
        self.assertEqual(output, ["42"])

    def test_integer_division_matches_ps_numeric_semantics(self):
        output = self.compile_and_run(
            'ps 3 / 2\n'
        )
        self.assertEqual(output, ["1.5"])

    def test_floating_point_modulo_compiles_and_runs(self):
        output = self.compile_and_run(
            'value = 5.5 % 2.0\n'
            'ps value\n'
        )
        self.assertEqual(output, ["1.5"])

    def test_boolean_array_loop_variable_uses_value_type_after_loop(self):
        output = self.compile_and_run(
            'for flag in [true, false]\n'
            '    last = flag\n'
            'if last\n'
            '    ps "true"\n'
            'else\n'
            '    ps "false"\n'
        )
        self.assertEqual(output, ["false"])

    def test_generated_cpp_preserves_ps_source_line_locations(self):
        source = (
            'value = 3\n'
            'func calculate(amount)\n'
            '    result = amount * 2\n'
            '    return result\n'
            'ps calculate(value)\n'
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)

        self.assertIn('#line 1 "main.ps"', cpp)
        self.assertIn('#line 2 "main.ps"', cpp)
        self.assertIn('#line 3 "main.ps"', cpp)
        self.assertIn('#line 4 "main.ps"', cpp)
        self.assertIn('#line 5 "main.ps"', cpp)

        # The standard source-location directives must remain valid C++17.
        if self.compiler:
            with tempfile.TemporaryDirectory(prefix="pstudio_source_map_test_") as workdir:
                source_path = pathlib.Path(workdir) / "main.cpp"
                executable_path = pathlib.Path(workdir) / "main"
                source_path.write_text(cpp, encoding="utf-8")
                compiled = subprocess.run(
                    [self.compiler, "-std=c++17", str(source_path), "-o", str(executable_path)],
                    capture_output=True, text=True, encoding="utf-8",
                    errors="replace", timeout=20, check=False,
                )
                self.assertEqual(
                    compiled.returncode, 0,
                    msg="Generated C++ with source mapping failed to compile:\n"
                        + compiled.stderr + "\n--- C++ ---\n" + cpp,
                )

    def test_generated_cpp_uses_safe_ps_source_basename(self):
        tree = app.parse(app.tokenize("ps 1\n"))

        cpp = app.generate_cpp(tree, "Scripts\\player.ps")
        self.assertIn('#line 1 "player.ps"', cpp)

        sanitized = app.generate_cpp(tree, '../../bad".ps')
        self.assertIn('#line 1 "bad_.ps"', sanitized)
        self.assertNotIn('../../', sanitized)

    def test_cpp_compiler_diagnostic_points_to_original_ps_line(self):
        if not self.compiler:
            self.skipTest("g++ is not installed; C++ diagnostic mapping test skipped.")

        source = (
            'func get_value()\n'
            '    return "x"\n'
            'if get_value() == 1\n'
            '    ps "unreachable"\n'
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)

        with tempfile.TemporaryDirectory(prefix="pstudio_source_error_test_") as workdir:
            source_path = pathlib.Path(workdir) / "main.cpp"
            executable_path = pathlib.Path(workdir) / "main"
            source_path.write_text(cpp, encoding="utf-8")
            compiled = subprocess.run(
                [self.compiler, "-std=c++17", str(source_path), "-o", str(executable_path)],
                capture_output=True, text=True, encoding="utf-8",
                errors="replace", timeout=20, check=False,
            )
            self.assertNotEqual(compiled.returncode, 0, msg="The deliberately incompatible comparison unexpectedly compiled.")
            self.assertRegex(compiled.stderr, r"main\.ps:3(?::|\b)")

    def test_typed_ir_resolves_symbols_and_preserves_source_map(self):
        source = (
            "let count: int = 2\n"
            "total = count + 1\n"
            "ps total\n"
        )
        tree = app.parse(app.tokenize(source))
        ir = app.build_typed_ir(tree, source_name="main.ps")
        self.assertEqual(ir["kind"], "PStudioTypedIR")
        self.assertEqual(ir["version"], 1)
        self.assertEqual(ir["language"], "ps")
        count = next(symbol for symbol in ir["symbols"] if symbol["name"] == "count")
        total = next(symbol for symbol in ir["symbols"] if symbol["name"] == "total")
        self.assertEqual(count["type"], "int")
        self.assertEqual(count["kind"], "variable")
        assignment = ir["ast"]["body"][1]
        self.assertEqual(assignment["symbol_id"], total["id"])
        self.assertEqual(assignment["value"]["left"]["symbol_id"], count["id"])
        self.assertEqual(ir["source_map"][0]["line"], 1)

    def test_cpp_backend_and_reference_interpreter_accept_typed_ir(self):
        source = "let count: int = 5\nps count\n"
        tree = app.parse(app.tokenize(source))
        ir = app.build_typed_ir(tree)
        self.assertIn("std::optional<int> count;", app.generate_cpp(ir))
        interpreter = app.PsInterpreter(ir)
        self.assertEqual(interpreter.run(), "5")

    def test_new_2d_runtime_apis_validate_inside_game_lifecycle_functions(self):
        source = (
            "func update(dt)\n"
            "    set_camera_2d(480, 270, 1.0)\n"
            '    tilemap_set("world", 2, 3, 1)\n'
            '    tilemap_define_tile("world", 1, "grass.png")\n'
            '    tilemap_draw("world", 0, 0)\n'
            '    play_sprite_animation(["idle_0.png", "idle_1.png"], 0.12)\n'
            '    set_2d_light(480, 270, 180, "#ffe2b0", 1.2)\n'
            "    stop_sprite_animation()\n"
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree, allow_game=True)



    def test_typed_ir_tracks_declarations_reads_writes_and_calls(self):
        source = (
            "score = 1\n"
            "increase(score)\n"
            "func increase(value)\n"
            "    score = score + value\n"
        )
        ir = app.build_typed_ir(app.parse(app.tokenize(source)), allow_game=True, source_name="main.ps")
        score = next(item for item in ir["symbols"] if item["name"] == "score")
        score_refs = [item for item in ir["references"] if item["symbol_id"] == score["id"]]
        self.assertGreaterEqual(len(score_refs), 4)
        self.assertEqual(score_refs[0]["kind"], "declaration")
        self.assertIn("read", {item["kind"] for item in score_refs})
        self.assertIn("write", {item["kind"] for item in score_refs})
        self.assertEqual(score["declaration_range"]["start"], {"line": 0, "character": 0})

    def test_ps_definition_references_and_rename_endpoints_use_utf16_offsets(self):
        client = app.app.test_client()
        source = 'ps "😀"\nscore = 1\nps score\n'
        cursor = len(source[:source.rindex("score")].encode("utf-16-le")) // 2
        payload = {"code": source, "filename": "main.ps", "offset": cursor}
        definition = client.post("/definition", json=payload)
        self.assertEqual(definition.status_code, 200, definition.get_json())
        self.assertEqual(definition.get_json()["target"]["start"], {"line": 1, "character": 0})
        references = client.post("/references", json=payload)
        self.assertEqual(references.status_code, 200, references.get_json())
        self.assertGreaterEqual(len(references.get_json()["references"]), 2)
        renamed = client.post("/rename", json={**payload, "new_name": "points"})
        self.assertEqual(renamed.status_code, 200, renamed.get_json())
        self.assertGreaterEqual(renamed.get_json()["edit_count"], 2)

    def test_ps_rename_rejects_same_scope_collisions_and_invalid_names(self):
        client = app.app.test_client()
        source = "score = 1\nincrease = 2\nps score\n"
        cursor = len(source[:source.index("score")].encode("utf-16-le")) // 2
        payload = {"code": source, "filename": "main.ps", "offset": cursor}
        collision = client.post("/rename", json={**payload, "new_name": "increase"})
        self.assertEqual(collision.status_code, 409)
        invalid = client.post("/rename", json={**payload, "new_name": "not-valid"})
        self.assertEqual(invalid.status_code, 400)
        reserved = client.post("/rename", json={**payload, "new_name": "if"})
        self.assertEqual(reserved.status_code, 400)

    def test_2d_physics_apis_validate_inside_game_lifecycle_functions(self):
        source = (
            "func update(dt)\n"
            '    physics_create_body_2d("player", 0, 0, 16, 16, 1.0)\n'
            '    physics_create_circle_body_2d("orb", 0, 0, 8, 1.0)\n'
            '    physics_create_capsule_body_2d("hero", 0, 0, 8, 24, 1.0)\n'
            '    physics_create_polygon_body_2d("crate", 0, 0, [[-8,-8],[8,-8],[0,8]], 1.0)\n'
            '    physics_set_velocity_2d("player", 20, 0)\n'
            '    physics_set_filter_2d("player", 1, 65535)\n'
            '    physics_apply_force_2d("player", 0, -100)\n'
            "    physics_step_2d(dt)\n"
            "    stats = physics_get_stats_2d()\n"
            '    state = physics_get_state_2d("player")\n'
            '    physics_destroy_body_2d("temporary")\n'
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree, allow_game=True)

    def test_2d_shape_constructor_apis_reject_wrong_arity(self):
        cases = (
            'physics_create_circle_body_2d("orb", 0, 0, 8)\n',
            'physics_create_capsule_body_2d("hero", 0, 0, 8, 24)\n',
            'physics_create_polygon_body_2d("crate", 0, 0, [], 1.0, 99)\n',
        )
        for call in cases:
            with self.subTest(call=call):
                source = "func update(dt)\n    " + call
                with self.assertRaisesRegex(Exception, "引数"):
                    app.validate_ast(app.parse(app.tokenize(source)), allow_game=True)

    def test_2d_physics_api_rejects_wrong_arity(self):
        source = 'func update(dt)\n    physics_step_2d()\n'
        with self.assertRaisesRegex(Exception, "引数"):
            app.validate_ast(app.parse(app.tokenize(source)), allow_game=True)

    def test_typed_let_declarations_compile_and_preserve_float_widening(self):
        source = (
            "let count: int = 4\n"
            "let total: float = 1.5\n"
            "total = count + 0\n"
            "ps total\n"
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)
        self.assertIn("std::optional<int> count;", cpp)
        self.assertIn("std::optional<double> total;", cpp)
        self.assertEqual(self.compile_and_run(source), ["4"])

    def test_typed_let_rejects_incompatible_initializers(self):
        source = 'let count: int = "four"\n'
        with self.assertRaisesRegex(Exception, "型注釈と初期値が一致しません"):
            app.validate_ast(app.parse(app.tokenize(source)))

    def test_typed_let_rejects_incompatible_reassignment(self):
        source = 'let count: int = 4\ncount = "four"\n'
        with self.assertRaisesRegex(Exception, "型付き変数"):
            app.validate_ast(app.parse(app.tokenize(source)))

    def test_typed_game_global_can_be_updated_from_a_lifecycle_function(self):
        source = (
            "let attack_timer: float = 0.0\n"
            "func update(dt)\n"
            "    attack_timer += dt\n"
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree, allow_game=True)

    def test_typed_integer_rejects_float_compound_assignment(self):
        source = "let count: int = 1\ncount += 0.5\n"
        with self.assertRaisesRegex(Exception, "複合代入型"):
            app.validate_ast(app.parse(app.tokenize(source)))

    def test_let_remains_available_as_an_untyped_variable_name(self):
        source = "let = 7\nps let\n"
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        self.assertEqual(self.compile_and_run(source), ["7"])

    def test_typed_let_rejects_duplicate_declarations(self):
        source = "let count: int = 4\nlet count: int = 5\n"
        with self.assertRaisesRegex(Exception, "既に宣言"):
            app.validate_ast(app.parse(app.tokenize(source)))

    def test_generated_cpp_qualifies_standard_library_symbols(self):
        source = (
            'values = [1, 2]\n'
            'message = "ready"\n'
            'ps len(values)\n'
            'ps message\n'
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)

        self.assertNotIn("using namespace std;", cpp)
        self.assertIn("std::vector<int>", cpp)
        self.assertIn("std::string", cpp)
        self.assertIn("std::optional", cpp)
        self.assertIn("std::cout", cpp)
        self.assertEqual(self.compile_and_run(source), ["2", "ready"])

    def test_range_loops_lower_to_allocation_free_counted_loops(self):
        source = (
            "total = 0\n"
            "for item in range(5)\n"
            "    total += item\n"
            "for item in range(5, 0, -2)\n"
            "    total += item\n"
            "for item in range(3, 8, 0)\n"
            "    total += 100\n"
            "ps total\n"
        )
        tree = app.parse(app.tokenize(source))
        app.validate_ast(tree)
        cpp = app.generate_cpp(tree)

        self.assertIn("const int __pstudio_range_start_0", cpp)
        self.assertIn("const int __pstudio_range_stop_0", cpp)
        self.assertIn("const int __pstudio_range_step_0", cpp)
        self.assertNotIn(": range(", cpp)
        self.assertEqual(self.compile_and_run(source), ["19"])

    def test_cpp_reserved_identifier_is_rejected_as_ps_semantic_error(self):
        tree = app.parse(app.tokenize("class = 1\n"))
        with self.assertRaisesRegex(Exception, r"C\+\+予約語"):
            app.validate_ast(tree)

    def test_boolean_literal_cannot_be_assigned_as_identifier(self):
        tree = app.parse(app.tokenize("true = 1\n"))
        with self.assertRaisesRegex(Exception, "論理値"):
            app.validate_ast(tree)

    def test_reserved_cpp_function_name_is_rejected(self):
        tree = app.parse(app.tokenize("func namespace()\n    return 1\n"))
        with self.assertRaisesRegex(Exception, r"C\+\+予約語"):
            app.validate_ast(tree)


if __name__ == "__main__":
    unittest.main()
