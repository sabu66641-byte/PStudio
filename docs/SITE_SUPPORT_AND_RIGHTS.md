# PStudio site support and rights notice

Updated: 2026-12-09

## Public support channels

- Email: PStudio.support.jp@gmail.com
- Discord handle: @b5yw

The public support form is a client-side mailto composer. It validates required fields in the browser and opens the visitor's configured mail application. It does not POST the form body to the PStudio server or persist submissions. The page also exposes the email address as a direct fallback. The service additionally publishes `/.well-known/security.txt` and a repository `SECURITY.md` with a private reporting channel and coordinated-disclosure guidance.

## Rights and licensing policy

- Original PStudio code, product name, logos, interface design, official documentation, and bundled assets are distinct from content created or imported by users.
- PStudio does not claim ownership of games, scripts (including `.ps` source), scenarios, models, images, audio, or other original works created by users merely because they are made with PStudio.
- The intended product policy is not to impose unnecessary restrictions on publishing, distributing, or commercially exploiting user-created works. This policy does not waive any third-party rights or license conditions that apply to material included in a project.
- Third-party libraries, fonts, models, textures, audio, shaders, examples, and other assets remain governed by their respective licenses and rights holders. PStudio's copyright notice does not replace those notices or grant permissions on their behalf.
- As of this update, no single project-wide license granting blanket redistribution or modification rights to the entire PStudio codebase is published. Public repository visibility alone must not be interpreted as such a grant.

The project-wide engine license and a complete third-party software / asset notice inventory are not finalized. A preliminary, explicitly incomplete dependency / codec inventory is maintained in [docs/THIRD_PARTY_LICENSE_INVENTORY.md](THIRD_PARTY_LICENSE_INVENTORY.md). It is not a substitute for the final shipped third-party notice bundle. Before publishing a broad reuse or redistribution grant, the project must identify the exact covered files, exceptions, dependencies, attribution requirements, and treatment of user-created output. Any final commercial terms must match the actual product behavior and be reviewed before paid services are activated.

## Commercial disclosure

The public Plans page lists the agreed planning prices: Free ¥0; Pro ¥1,000/month and ¥12,000/year; Ultra ¥1,500/month and ¥14,400/year (20% annual discount); Creator Support ¥300/month and ¥3,600/year. Only Ultra receives the annual discount. These are published price plans, not a statement that checkout is live. The site clearly marks paid purchases as unavailable. The current codebase does not enable live checkout or paid entitlements. Do not expose a purchase CTA until checkout, verified webhooks, idempotent subscription lifecycle handling, refund/cancellation handling, and legal/operational review are implemented. Tax-inclusion status and final billing terms must be settled before accepting payment.

## Before enabling paid services

- Publish Terms of Service and a Privacy Policy that match actual data collection, processing, storage, retention, and deletion.
- Publish Japanese commercial disclosures where required and confirm payment-provider eligibility and contracting arrangements.
- Complete the third-party software, font, model, texture, sound, shader, and sample-asset license inventory.
- Define support response expectations and a private vulnerability disclosure process.
- Review all legal and payment language with qualified adult/legal and accounting support before taking payments.
