'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const template = fs.readFileSync(path.join(root, 'templates', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.py'), 'utf8');

function sectionBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, 'missing section start: ' + startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, 'missing section end: ' + endMarker);
  return source.slice(start, end);
}

test('commercial pages never replace the editor or open a purchase surface on startup', () => {
  const activePages = [...template.matchAll(/<section class="page active" id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(activePages, ['page-execute']);
  assert.match(template, /id="header-plan-button" onclick="showPage\('plans'\)"/);
  assert.match(template, /id="menu-support" onclick="showPage\('support'\)"/);

  const plans = sectionBetween(template, 'id="page-plans"', 'id="page-support"');
  assert.doesNotMatch(plans, /class="[^"]*(?:active|modal|overlay)[^"]*"/i);
  assert.doesNotMatch(plans, /(?:stripe|checkout\.session|payment-intent|subscribe-now|purchase-now)/i);
  assert.doesNotMatch(plans, /<button\b(?![^>]*data-billing-period=)/i);
  assert.doesNotMatch(plans, /<a\b[^>]*href=/i);
  assert.match(plans, /オンライン購入は準備中/);
  assert.match(plans, /購入機能、決済事業者、返金・解約条件/);
});

test('Plans page switches monthly and annual prices through the pricing module without checkout actions', () => {
  const plans = sectionBetween(template, 'id="page-plans"', 'id="page-support"');
  const pricingModule = fs.readFileSync(path.join(root, 'static', 'pstudio_pricing.mjs'), 'utf8');
  assert.match(plans, /role="group" aria-labelledby="pricing-billing-label"/);
  assert.match(plans, /data-billing-period="monthly"[^>]*aria-pressed="true"/);
  assert.match(plans, /data-billing-period="annual"[^>]*aria-pressed="false"/);
  assert.match(plans, /data-monthly-jpy="1000" data-annual-jpy="12000"/);
  assert.match(plans, /data-monthly-jpy="1500" data-annual-jpy="14400"/);
  assert.match(plans, /data-monthly-jpy="300" data-annual-jpy="3600"/);
  assert.match(plans, /data-pricing-annual-only hidden/);
  assert.match(pricingModule, /function setBillingPeriod\(period\)/);
  assert.match(pricingModule, /price\.dataset\.annualJpy/);
  assert.match(pricingModule, /button\.setAttribute\("aria-pressed"/);
  assert.match(pricingModule, /summary\.hidden = activePeriod === "annual"/);
  assert.match(pricingModule, /annualDiscount\.hidden = activePeriod !== "annual"/);
  assert.match(pricingModule, /fetch\(FX_URL/);
  assert.doesNotMatch(plans, /<button\b(?![^>]*data-billing-period=)/i);
  assert.doesNotMatch(plans, /(?:stripe|checkout\.session|payment-intent|subscribe-now|purchase-now)/i);
});
test('published plan labels and annual prices match the approved price schedule', () => {
  const plans = sectionBetween(template, 'id="page-plans"', 'id="page-support"');
  for (const value of [
    '¥0', '¥1,000', '年払い ¥12,000 / 年',
    '¥1,500', '年払い ¥14,400 / 年',
    '年払い 20% OFF', '年間 ¥3,600 お得',
    '¥300', '年払い ¥3,600 / 年'
  ]) assert.ok(plans.includes(value), 'missing approved price text: ' + value);
  assert.match(plans, /年払い割引なし/);
});

test('support page is minimal, monochrome and uses only the public email channel', () => {
  const support = sectionBetween(template, 'id="page-support"', 'id="page-privacy"');
  assert.match(support, /お問い合わせ/);
  assert.match(support, /内容を確認のうえ、必要に応じて返信します/);
  assert.match(support, /mailto:PStudio\.support\.jp@gmail\.com/);
  assert.doesNotMatch(support, /Discord|@b5yw|support-contact-form|support-channel/);
  assert.match(support, /class="support-credits"/);
  assert.match(support, /プライバシーポリシー/);
  assert.match(support, /利用規約/);
  assert.match(support, /資金決済法に基づく表示/);
  assert.match(support, /特定商取引法に基づく表示/);
  assert.match(support, /運営者情報/);
  assert.match(support, /Copyright © 2026 PStudio/);
  assert.doesNotMatch(support, /#b7a477|#b99e67|support-legal-notice/);
});

test('privacy, terms and commercial information are substantive direct-addressable pages', () => {
  for (const [id, title, required] of [
    ['page-privacy', 'プライバシーポリシー', '端末内に保存される情報'],
    ['page-terms', '利用規約', '利用者が自ら制作したソースコード'],
    ['page-payment', '資金決済法に基づく表示', '前払式支払手段'],
    ['page-commerce', '特定商取引法に基づく表示', 'オンライン決済を受け付けていません'],
    ['page-company', '運営者情報', 'PStudio']
  ]) {
    const page = sectionBetween(template, 'id="' + id + '"', '</section>');
    assert.ok(page.includes(title), id + ' title missing');
    assert.ok(page.includes(required), id + ' required content missing');
  }
  for (const route of ['/privacy-policy','/terms','/payment-services-act','/specified-commercial-transactions-act','/operator-info','/plans','/support']) {
    assert.ok(app.includes('@app.route("' + route + '")'), 'missing direct route ' + route);
  }
  assert.match(template, /PSTUDIO_PAGE_PATHS/);
  assert.match(template, /window\.addEventListener\("popstate"/);
});

test('security disclosure points to the current private reporting mailbox', () => {
  const app = fs.readFileSync(path.join(root, 'app.py'), 'utf8');
  const policy = fs.readFileSync(path.join(root, 'SECURITY.md'), 'utf8');
  assert.match(app, /\.well-known\/security\.txt/);
  assert.match(app, /Contact: mailto:PStudio\.support\.jp@gmail\.com/);
  assert.match(policy, /PStudio\.support\.jp@gmail\.com/);
});
