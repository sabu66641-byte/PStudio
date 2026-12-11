import unittest

import app


class ParserResourceLimitTests(unittest.TestCase):
    def test_total_token_count_is_bounded(self):
        source = "x = 1\n" * 12501
        with self.assertRaisesRegex(Exception, "トークン上限"):
            app.tokenize(source)

    def test_tokens_per_line_are_bounded(self):
        source = "x = " + " + ".join(["1"] * 256)
        with self.assertRaisesRegex(Exception, "1行は最大"):
            app.tokenize(source)

    def test_indentation_nesting_is_bounded(self):
        source = "".join(
            (" " * (level * 4)) + "if true\n"
            for level in range(app.MAX_PS_INDENT_LEVEL + 2)
        )
        with self.assertRaisesRegex(Exception, "インデント上限"):
            app.tokenize(source)

    def test_expression_parenthesis_nesting_is_bounded(self):
        depth = app.MAX_PS_EXPRESSION_NESTING + 1
        source = "value = " + ("(" * depth) + "1" + (")" * depth) + "\n"
        with self.assertRaisesRegex(Exception, "式のネスト上限"):
            app.parse(app.tokenize(source))

    def test_mismatched_closers_cannot_bypass_expression_nesting_limit(self):
        depth = app.MAX_PS_EXPRESSION_NESTING + 1
        source = "value = " + ("(" * depth) + ("]" * depth) + "\n"
        with self.assertRaisesRegex(Exception, "式のネスト上限"):
            app.parse(app.tokenize(source))

    def test_power_operator_remains_right_associative(self):
        tree = app.parse(app.tokenize("value = 2 ** 3 ** 2\n"))
        expression = tree["body"][0]["value"]
        self.assertEqual(expression["type"], "BinaryExpr")
        self.assertEqual(expression["op"], "**")
        self.assertEqual(expression["right"]["type"], "BinaryExpr")
        self.assertEqual(expression["right"]["op"], "**")

    def test_chained_unary_operators_are_parsed_without_recursive_descent(self):
        source = "value = " + ("!" * 200) + "1\n"
        tree = app.parse(app.tokenize(source))
        expression = tree["body"][0]["value"]
        depth = 0
        while expression["type"] == "UnaryExpr":
            depth += 1
            expression = expression["right"]
        self.assertEqual(depth, 200)
        self.assertEqual(expression["type"], "Literal")

    def test_tokenizer_treats_lf_crlf_and_cr_sources_identically(self):
        source_lf = 'value = 1\nlabel = "hello"\nif true\n    result = value + 1\n'
        source_crlf = source_lf.replace("\n", "\r\n")
        source_cr = source_lf.replace("\n", "\r")
        expected = app.tokenize(source_lf)
        self.assertEqual(app.tokenize(source_crlf), expected)
        self.assertEqual(app.tokenize(source_cr), expected)

    def test_tokenizer_reuses_the_precompiled_pattern_across_requests(self):
        pattern = app.PS_TOKEN_PATTERN
        first = app.tokenize("value = 1\n")
        second = app.tokenize('label = "hello"\n')
        self.assertIs(app.PS_TOKEN_PATTERN, pattern)
        self.assertEqual(first[0]["value"], "value")
        self.assertEqual(second[0]["value"], "label")

    def test_token_columns_preserve_utf16_offsets_for_astral_unicode(self):
        tokens = app.tokenize('value = "😀"\n')
        string_token = next(token for token in tokens if token["type"] == "STRING")
        self.assertEqual(string_token["start_column"], 8)
        self.assertEqual(string_token["end_column"], 12)
        self.assertEqual(string_token["column"], 9)

    def test_tokenizer_reports_invalid_character_column_after_astral_unicode(self):
        source = 'value = "😀" @'
        expected_column = len(source[:source.index("@")].encode("utf-16-le")) // 2 + 1
        with self.assertRaisesRegex(Exception, rf"列 {expected_column}"):
            app.tokenize(source)


if __name__ == "__main__":
    unittest.main()
