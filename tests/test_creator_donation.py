import unittest
from dataclasses import FrozenInstanceError

from creator_donation import (
    CreatorDonationOrder,
    DonationAmountError,
    MAX_DONATION_JPY,
    MIN_DONATION_JPY,
    create_donation_order,
    validate_donation_amount,
)


class CreatorDonationAmountTests(unittest.TestCase):
    def test_accepts_minimum_maximum_and_all_100_yen_steps(self):
        self.assertEqual(validate_donation_amount(100), MIN_DONATION_JPY)
        self.assertEqual(validate_donation_amount(10_000), MAX_DONATION_JPY)
        for amount in range(100, 10_001, 100):
            with self.subTest(amount=amount):
                self.assertEqual(validate_donation_amount(amount), amount)

    def test_accepts_ascii_decimal_form_values(self):
        self.assertEqual(validate_donation_amount("100"), 100)
        self.assertEqual(validate_donation_amount(" 1000 "), 1000)

    def test_rejects_out_of_range_values(self):
        for value in (0, -100, 99, 10_001, 20_000):
            with self.subTest(value=value):
                with self.assertRaises(DonationAmountError):
                    validate_donation_amount(value)

    def test_rejects_values_that_are_not_100_yen_steps(self):
        for value in (101, 999, 9_999):
            with self.subTest(value=value):
                with self.assertRaises(DonationAmountError):
                    validate_donation_amount(value)

    def test_rejects_ambiguous_or_non_integer_inputs(self):
        for value in (True, False, 100.0, 100.5, None, [], {}, "1,000", "¥1000", "1e3", "+100", "１００", ""):
            with self.subTest(value=value):
                with self.assertRaises(DonationAmountError):
                    validate_donation_amount(value)

    def test_rejects_excessively_long_numeric_input(self):
        with self.assertRaises(DonationAmountError):
            validate_donation_amount("9" * 100_000)

    def test_order_constructor_cannot_bypass_validation_or_change_fixed_terms(self):
        for value in (True, 100.5, 99, 101, 10_001):
            with self.subTest(value=value):
                with self.assertRaises(DonationAmountError):
                    CreatorDonationOrder(amount_jpy=value)
        with self.assertRaises(TypeError):
            CreatorDonationOrder(amount_jpy=1000, currency="USD")

    def test_factory_rejects_invalid_amounts(self):
        for value in (99, 101, 10_001, 100.5, True, "1,000"):
            with self.subTest(value=value):
                with self.assertRaises(DonationAmountError):
                    create_donation_order(value)

    def test_order_is_one_time_and_does_not_grant_product_entitlements(self):
        order = create_donation_order("1 000".replace(" ", ""))
        self.assertEqual(
            order,
            CreatorDonationOrder(amount_jpy=1000),
        )
        with self.assertRaises(FrozenInstanceError):
            order.amount_jpy = 3000


if __name__ == "__main__":
    unittest.main()
