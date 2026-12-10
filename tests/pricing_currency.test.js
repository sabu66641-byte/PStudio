const test = require("node:test");
const assert = require("node:assert/strict");

test("pricing uses locale-specific display currencies and valid JPY reference conversion", async () => {
  const pricing = await import("../static/pstudio_pricing.mjs");

  const expected = {
    ja: "JPY",
    en: "USD",
    zh: "CNY",
    es: "EUR",
    fr: "EUR",
    ko: "KRW"
  };
  assert.deepEqual(pricing.PRICING_SUPPORTED_LANGUAGES, Object.keys(expected));
  for (const [language, currency] of Object.entries(expected)) {
    assert.equal(pricing.getPricingCurrency(language).currency, currency);
    assert.ok(pricing.PRICING_COPY[language].donationTitle);
    assert.ok(pricing.PRICING_COPY[language].donationSeparationNote);
    assert.ok(pricing.PRICING_COPY[language].donationCurrencyNote);
    assert.equal(pricing.PRICING_COPY[language].proFeatures.length, 5);
    assert.equal(pricing.PRICING_COPY[language].ultraFeatures.length, 8);
  }
  assert.equal(pricing.getPricingCurrency("unknown").currency, "JPY");

  assert.equal(pricing.convertJPY(1000, "USD", { USD: 0.01 }), 10);
  assert.equal(pricing.convertJPY(1000, "CNY", { CNY: 0.05 }), 50);
  assert.equal(pricing.convertJPY(1000, "EUR", { EUR: 0.006 }), 6);
  assert.equal(pricing.convertJPY(1000, "KRW", { KRW: 9 }), 9000);
  assert.equal(pricing.convertJPY(1000, "JPY", {}), 1000);
  assert.equal(pricing.formatCurrency(10, "USD", "en-US"), "$10.00");
  assert.equal(pricing.formatCurrency(1000, "JPY", "en-US"), "¥1,000");
});

test("pricing conversion rejects invalid amounts and missing or invalid reference rates", async () => {
  const { convertJPY, formatCurrency } = await import("../static/pstudio_pricing.mjs");
  for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, "not-a-number"]) {
    assert.throws(() => convertJPY(value, "USD", { USD: 0.01 }), TypeError);
  }
  assert.throws(() => convertJPY(100, "USD", {}), RangeError);
  assert.throws(() => convertJPY(100, "USD", { USD: 0 }), RangeError);
  assert.throws(() => convertJPY(100, "USD", { USD: -1 }), RangeError);
  assert.throws(() => formatCurrency(-1, "USD", "en-US"), TypeError);
});
