# PStudio site support and rights notice

Updated: 2026-12-09

## Public support channels

- Email: PStudio.support.jp@gmail.com
- Discord handle: @b5yw

The public support form is a client-side mailto composer. It validates required fields in the browser and opens the visitor's configured mail application. It does not POST the form body to the PStudio server or persist submissions. The page also exposes the email address as a direct fallback. The service additionally publishes `/.well-known/security.txt` and a repository `SECURITY.md` with a private reporting channel and coordinated-disclosure guidance.

## Rights notice

The site displays a 2026 PStudio copyright notice for original PStudio materials. The notice explicitly avoids claiming ownership of third-party libraries, fonts, models, audio, samples, or other assets. The notice itself does not grant a project-wide redistribution or modification license.

The repository's project-wide license and third-party license inventory must be finalized separately before making broader open-source or commercial redistribution claims.

## Commercial disclosure

The public Plans page lists the agreed planning prices: Free ¥0; Pro ¥1,000/month and ¥12,000/year; Ultra ¥1,500/month and ¥14,400/year (20% annual discount); Creator Support ¥300/month and ¥3,600/year. Only Ultra receives the annual discount. These are published price plans, not a statement that checkout is live. The site clearly marks paid purchases as unavailable. The current codebase does not enable live checkout or paid entitlements. Do not expose a purchase CTA until checkout, verified webhooks, idempotent subscription lifecycle handling, refund/cancellation handling, and legal/operational review are implemented. Tax-inclusion status and final billing terms must be settled before accepting payment.

## Before enabling paid services

- Publish Terms of Service and a Privacy Policy that match actual data collection, processing, storage, retention, and deletion.
- Publish Japanese commercial disclosures where required and confirm payment-provider eligibility and contracting arrangements.
- Complete the third-party software, font, model, texture, sound, shader, and sample-asset license inventory.
- Define support response expectations and a private vulnerability disclosure process.
- Review all legal and payment language with a qualified adult/legal and accounting support before taking payments.
