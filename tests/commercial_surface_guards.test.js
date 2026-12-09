'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const template = fs.readFileSync(path.join(root, 'templates', 'index.html'), 'utf8');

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
  assert.match(template, /id="menu-plans" onclick="showPage\('plans'\)"/);
  assert.match(template, /id="menu-support" onclick="showPage\('support'\)"/);

  const plans = sectionBetween(template, 'id="page-plans"', 'id="page-support"');
  assert.doesNotMatch(plans, /class="[^"]*(?:active|modal|overlay)[^"]*"/i);
  assert.doesNotMatch(plans, /(?:stripe|checkout\.session|payment-intent|subscribe-now|purchase-now)/i);
  assert.doesNotMatch(plans, /<button\b(?![^>]*data-billing-period=)/i);
  assert.doesNotMatch(plans, /<a\b[^>]*href=/i);
  assert.match(plans, /オンライン購入は準備中/);
  assert.match(plans, /購入機能、決済事業者、返金・解約条件/);
});

test('Plans page switches monthly and annual price displays without exposing checkout actions', () => {
  const plans = sectionBetween(template, 'id="page-plans"', 'id="page-support"');
  assert.match(plans, /role="group" aria-labelledby="pricing-billing-label"/);
  assert.match(plans, /data-billing-period="monthly" aria-pressed="true"/);
  assert.match(plans, /data-billing-period="annual" aria-pressed="false"/);
  assert.match(plans, /data-monthly-price="¥1,000" data-monthly-suffix="\/月" data-annual-price="¥12,000" data-annual-suffix="\/年"/);
  assert.match(plans, /data-monthly-price="¥1,500" data-monthly-suffix="\/月" data-annual-price="¥14,400" data-annual-suffix="\/年"/);
  assert.match(plans, /data-monthly-price="¥300" data-monthly-suffix="\/月" data-annual-price="¥3,600" data-annual-suffix="\/年"/);
  assert.match(plans, /data-pricing-annual-only hidden/);

  const handler = sectionBetween(template, 'const root = document.getElementById("page-plans")', '</script>');
  assert.match(handler, /function setBillingPeriod\(period\)/);
  assert.match(handler, /price\.dataset\.annualPrice/);
  assert.match(handler, /button\.setAttribute\("aria-pressed"/);
  assert.match(handler, /summary\.hidden = annual/);
  assert.match(handler, /item\.hidden = !annual/);
  assert.doesNotMatch(handler, /fetch\(|XMLHttpRequest|checkout/i);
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

test('support form is an explicit user-initiated mail draft, not silent server collection', () => {
  const support = sectionBetween(template, 'id="page-support"', '</main>');
  assert.match(support, /id="support-contact-form"/);
  assert.match(support, /name="replyEmail" type="email"[^>]*required/);
  assert.match(support, /name="message"[^>]*required/);
  assert.match(support, /メールアプリで送信内容を作成/);
  assert.match(support, /PStudioのサーバーにフォーム内容は送信・保存されません/);
  assert.match(support, /mailto:PStudio\.support\.jp@gmail\.com/);
  assert.match(support, /@b5yw/);
  assert.match(support, /© 2026 PStudio/);
  assert.match(support, /第三者のライブラリ、フォント、モデル、音声、サンプル素材/);
  assert.match(support, /利用者自身が制作したゲーム、\\.psコード/);
  assert.match(support, /公開・配布・販売を不必要に制限しない/);
  assert.match(support, /包括的な再配布・改変ライセンスは公開していません/);
  assert.match(support, /第三者のソフトウェア・素材/);
  assert.match(support, /ライセンス一覧・正式な利用条件は整備中/);
  assert.match(support, /PStudioのサーバーへ自動送信・保存されることはありません/);

  const handler = sectionBetween(template, 'const form = document.getElementById("support-contact-form")', '</script>');
  assert.match(handler, /event\.preventDefault\(\)/);
  assert.match(handler, /window\.location\.href = "mailto:PStudio\.support\.jp@gmail\.com/);
  assert.doesNotMatch(handler, /fetch\(|XMLHttpRequest|navigator\.sendBeacon/);
});

test('security disclosure points to the current private reporting mailbox', () => {
  const app = fs.readFileSync(path.join(root, 'app.py'), 'utf8');
  const policy = fs.readFileSync(path.join(root, 'SECURITY.md'), 'utf8');
  assert.match(app, /\.well-known\/security\.txt/);
  assert.match(app, /Contact: mailto:PStudio\.support\.jp@gmail\.com/);
  assert.match(policy, /PStudio\.support\.jp@gmail\.com/);
});
