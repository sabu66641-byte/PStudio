"""Validation contract for one-time PStudio Creator Donations.

This module deliberately does not create payment sessions or record payments.
Payment activation must wait for authenticated/guest checkout policy, durable
contribution records, provider webhook verification, idempotency, refunds, and
guardian/legal review.
"""

from dataclasses import dataclass, field


MIN_DONATION_JPY = 100
MAX_DONATION_JPY = 10_000
DONATION_STEP_JPY = 100


class DonationAmountError(ValueError):
    """Raised when a Creator Donation amount violates the public contract."""


@dataclass(frozen=True, slots=True)
class CreatorDonationOrder:
    """Validated one-time contribution terms; not a payment confirmation."""

    amount_jpy: int
    currency: str = field(default="JPY", init=False)
    cadence: str = field(default="one_time", init=False)
    grants_entitlement: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "amount_jpy", validate_donation_amount(self.amount_jpy))


def validate_donation_amount(value: object) -> int:
    """Return a normalized JPY amount or raise DonationAmountError.

    Accepts an integer or an ASCII decimal string (useful for HTML form input).
    Floats, booleans, signs, separators, currency symbols, and decimal values
    are rejected rather than rounded or silently coerced.
    """

    if isinstance(value, bool):
        raise DonationAmountError("金額は100円単位の整数で入力してください。")

    if isinstance(value, int):
        amount = value
    elif isinstance(value, str):
        normalized = value.strip()
        if not normalized or len(normalized) > 5:
            raise DonationAmountError("金額は100円から10,000円までで入力してください。")
        if not normalized.isascii() or not normalized.isdigit():
            raise DonationAmountError("金額は100円単位の整数で入力してください。")
        amount = int(normalized)
    else:
        raise DonationAmountError("金額は100円単位の整数で入力してください。")

    if amount < MIN_DONATION_JPY or amount > MAX_DONATION_JPY:
        raise DonationAmountError("支援金額は100円から10,000円までです。")

    if amount % DONATION_STEP_JPY != 0:
        raise DonationAmountError("支援金額は100円単位で指定してください。")

    return amount


def create_donation_order(value: object) -> CreatorDonationOrder:
    """Build immutable, validated one-time terms without initiating payment."""

    return CreatorDonationOrder(amount_jpy=validate_donation_amount(value))
