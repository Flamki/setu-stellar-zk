
# Setu

Private remittances on Stellar with compliance-oriented selective disclosure.

Setu is a production-oriented build for private remittance infrastructure on
Stellar. It turns the `soroban-privacy-pools` base implementation into a
remittance-focused flow:

1. Deposit a fixed-value note into a Soroban privacy pool.
2. Withdraw with a Groth16 proof of Merkle membership, nullifier correctness,
   and association-set membership.
3. Generate a selective-disclosure receipt proving that a spent nullifier links
   to a real deposited commitment and that the disclosed amount equals the
   committed value.
4. Let an auditor verify the receipt without learning the note secret.

The product story is cross-border stablecoin remittance: payment privacy for
families and small businesses, with an explicit compliance edge instead of a
black-box mixer.

> Prototype: this build runs on Stellar testnet, is not audited, and the proof
> does not establish everything the story implies. Read
> [Privacy & Compliance Limitations](docs/privacy-compliance-limitations.md)
> for what the proofs prove, what they do not prove, the anchor/off-ramp mock
> status, and the legal caveats. To check the claims yourself, start with
> [Submission Evidence](docs/evidence/README.md): what is live on testnet, what is
> a local proof, and what is a product mock.

## Ownership

Area ownership and review routing notes live in [`docs/OWNERSHIP.md`](docs/OWNERSHIP.md).
A `.github/CODEOWNERS` file is intentionally omitted until real maintainer handles are published.

## Live Testnet Deployment

- Contract: `CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT`
- Lab link:
  https://lab.stellar.org/r/testnet/contract/CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT
- WASM upload tx:
  https://stellar.expert/explorer/testnet/tx/c9c8ed3e1f6b988b76b29526967195aec4b135dc4bc29ad6fabde0073f701b51
- Contract deploy tx:
  https://stellar.expert/explorer/testnet/tx/3b9a86af7273750b54324c96fb3129a7677f59b7eb288b3c5de6dfe60abb019a
- Fresh deposit tx:
  https://stellar.expert/explorer/testnet/tx/adf901702fea3fcd09e0b8a94d19388d23d7579d05cbe8f7210b30489f9eb458
- Fresh association-root tx:
  https://stellar.expert/explorer/testnet/tx/709cf0d7530259e33b0af6ba0aa46d811947b1aa71a33f66042e275dfaafa938
- Fresh withdrawal tx:
  https://stellar.expert/explorer/testnet/tx/6d19b21f5f96ac4237ce85882c81c9d991cd88cfb4859fd59c359b28463cfb9a
- Disclosure VK install tx:
  https://stellar.expert/explorer/testnet/tx/d35c95b0c65ddaedee2b85cd52a5d248571abb36d56c42c3599235ef8d64c6e0

Fresh withdrawal public signals:

```json
[
  "33832171054643436472546998686772011210227251098487950275135154568712175384598",
  "1000000000",
  "30162851960749159054107963444341137279716337900493764726816877893946218126682",
  "30671046209969431012473152916297518771579159592633900587133061089753651787613"
]
```

Fresh disclosure public signals (v2, with per-receipt nonce; recomputed from
the sample inputs in `circuits/disclosure_private.json` via the compute-only
twin — the previously recorded v1 testnet values are superseded because the
tag derivation now includes `receiptNonce`):

```json
[
  "50965195888132986870075188991270610090721666015373119467878104864524153103363",
  "13504266674507873070437848741371028790142490341642731696694125123435309057848",
  "34148362321686645833561023478297102534116878299856681891161633532616282480240",
  "48504087352648101872232104541849549896624195243212218591472176225635135984236",
  "31337"
]
```

On the fresh patched deployment (recorded before the v2 receipt-nonce change;
those on-chain artifacts verify the **v1** four-signal circuit and are kept as
historical evidence only — re-running `scripts/build-circuits.sh` and the
testnet flow regenerates v2 artifacts):

Evidence location: [Submission Evidence](docs/evidence/README.md) collects the
links, results, and screenshots. The generated JSON and deployment outputs are
gitignored and not committed; `scripts/live_testnet_e2e.ps1` regenerates them.
The two `verify_disclosure` results below were read-only calls, so there is no
transaction for them.

- `snarkjs groth16 verify` for the disclosure proof returned `OK!`.
- `verify_disclosure(validProof, validPublicSignals)` returned `true`.
- `verify_disclosure(validProof, tamperedPublicSignals)` returned `false`.
- The withdrawal nullifier is stored on-chain:
  `4acc5489ab80200caae1eca0b44dd2335e92931ff51e358e4fc7381378367816`.

## What Is New In Setu

This repository is built on top of
[`ymcrcat/soroban-privacy-pools`](https://github.com/ymcrcat/soroban-privacy-pools)
(MIT). The fork already had the base privacy pool, BLS12-381 Groth16 verifier,
Poseidon parity, LeanIMT tree, nullifiers, association-set proof path, and
Circom-to-Soroban artifact conversion.

Setu adds:

- `circuits/disclosure.circom`: selective-disclosure receipt circuit.
- `circuits/disclosure_witness.circom`: helper circuit for deriving receipt
  public signals without a separate Poseidon implementation.
- `circuits/auditor_recompute.circom`: auditor-side recomputation helper.
- `contract/src/disclosure.rs`: `set_disclosure_vk`, `has_disclosure_vk`, and
  `verify_disclosure`.
- Safe proof/public-signal parsing in `libs/zk/src/lib.rs`, including
  canonical BLS12-381 scalar validation.
- Regression tests for malformed input and non-canonical public signals.
- `scripts/live_testnet_e2e.ps1`: reproducible patched testnet flow.

## ZK Statements

### Withdrawal Circuit

Public signals in snarkjs order (circuit outputs first, then
`component main {public [...]}` inputs):

```text
[nullifierHash, withdrawnValue, stateRoot, associationRoot]
```

`circuits/main.circom` proves:

- The prover knows a deposited note opening.
- The note commitment is included in the pool Merkle tree.
- The nullifier hash is correctly derived.
- The withdrawn value is at most the note value (the circuit does not itself
  pin it to a denomination; the contract does, see below).
- The note label is included in the current association set root.

The contract additionally checks:

- The association root in the proof matches the admin-set root.
- The Merkle root in the proof matches the current pool root.
- The nullifier has not already been used.
- The Groth16 proof verifies under the stored withdrawal VK.
- The proof's `withdrawnValue` equals the pool denomination set at deployment.

### Denomination

Each pool holds one fixed denomination, in the token's smallest unit, chosen at
deployment (`--denomination`, default `1000000000`) and readable with
`get_denomination`. It is a raw base-unit amount, not a currency amount: for a
7-decimal Stellar asset the default is 100 units, not 1. The CLI must generate
coins with the same value (`generate --denomination`). Several denominations
mean several pools, which split the anonymity set; read
[Denominations](docs/denominations.md) before choosing values. The contract is
a testnet prototype and this has not been audited.

### Commitment Uniqueness

The pool rejects a deposit when its exact 32-byte commitment already exists in
that pool. Repeated leaves remain valid in the generic LeanIMT library, but are
not valid pool deposits: an identical commitment represents the same note and
therefore cannot provide an independently spendable note or increase the useful
anonymity set. The contract checks duplicates before transferring the token.

This is exact commitment-byte uniqueness, not a general note registry. It does
not prove that distinct commitments were generated with fresh randomness or
have distinct nullifiers; withdrawal nullifier checks remain the double-spend
protection. The repository is a testnet prototype and these protocol limits
have not been independently audited.

### Withdrawal Event

Each successful withdrawal emits a `Withdrawal` event with one field, the
nullifier hash. The nullifier hash is already public in the withdrawal proof's
public signals and is stored on-chain to prevent replay, so the event metadata
adds no new exposure. The event is emitted only after Groth16 verification
succeeds, the nullifier is unused, and the transfer completes. A
duplicate-nullifier withdrawal or any other failed verification does not emit
the success event.

Privacy tradeoff: nullifier hashes are permanent public metadata. They are the
protocol's double-spend protection, not note secrets; the event simply makes
the already-public settlement marker available to indexers and auditors without
exposing the note secret, recipient, or amount beyond what the transfer already
reveals.

### Disclosure Circuit

`circuits/disclosure.circom` uses public signals:

```text
[nullifierHash, commitment, discloseHash, auditorTag, receiptNonce]
```

and private witness:

```text
value, label, nullifier, secret, recipientId, purpose, viewingKey
```

It proves:

- `nullifierHash = Poseidon255(nullifier)`.
- `commitment = Poseidon255(value, label, Poseidon255(nullifier, secret))`.
- `discloseHash = Poseidon255(recipientId, purpose, value)`.
- `auditorTag = Poseidon255(viewingKey, nullifierHash, receiptNonce)`.

`receiptNonce` is a prover-chosen, public per-receipt nonce (not a secret): it
is the domain separator that lets two receipts for the **same** withdrawal
(same `nullifierHash`, same `viewingKey`) carry different `auditorTag` values,
so repeated disclosures cannot be matched by comparing tags alone. v1 receipts
used the deterministic tag `Poseidon255(viewingKey, nullifierHash)` and carried
four public signals; they verify only under the archived v1 verification key,
never under a v2 key. Prototype limit: the circuit cannot force a fresh nonce —
a prover who reuses one recreates the v1 linkability for those receipts. Pinned
derivation examples live in `libs/zk/testdata/receipt_tags.json` and are
checked by `cargo test -p zk`.

`verify_disclosure` additionally checks:

- `nullifierHash` is already spent in this pool.
- `commitment` is a real deposited leaf in this pool.
- The receipt proof verifies under the disclosure VK.

Important v1 limit: `value` is cryptographically tied to the deposited
commitment. `recipientId` and `purpose` are prover-asserted context hashed into
the receipt; they are not deposit-time committed facts. A production-grade
version should bind those fields into the deposit commitment or verify an
off-ramp signature over them.

## Security Fix From Audit

The audit found a serious cross-layer issue: public signals were parsed into
field elements while set-membership checks used raw bytes. A proof could be
replayed with a non-canonical encoding such as `n + r`, where the pairing
reduces mod `r` but the nullifier set sees a different byte string.

Setu fixes this by:

- Making `Proof::from_bytes` and `PublicSignals::from_bytes` return `Result`.
- Rejecting malformed/truncated proof and public-signal byte arrays.
- Rejecting any BLS12-381 scalar public signal greater than or equal to the
  scalar modulus.
- Returning normal proof-failure responses instead of trapping.

Regression tests cover:

- Truncated proof bytes.
- Truncated public-signal payloads.
- Non-canonical public signals.
- Disclosure verifier malformed inputs.
- Withdraw rejecting non-canonical public signals without storing a nullifier.

The full byte layout (Proof, PublicSignals length prefix, endianness, field
modulus, rejection cases, and withdrawal/disclosure signal order) is specified in
[Public Signal Serialization](docs/public-signal-serialization.md).

## circom2soroban Conversion Audit

`cli/circom2soroban` is the bridge that turns snarkjs Groth16 artifacts into the
byte layout `libs/zk` deserializes on-chain. It has been audited and hardened:

- **snarkjs assumptions**: artifacts must come from **snarkjs 0.7.x** on the
  **BLS12-381** curve (the setup scripts run `snarkjs powersoftau new
  bls12-381`). Default BN254 artifacts are not compatible and are rejected as
  out-of-field values. Each G2 coordinate is read as snarkjs `[c0, c1]`, and the
  projective `z` component of each point is intentionally ignored.
- **Malformed inputs fail clearly**: the CLI now prints a specific error and
  exits non-zero (instead of panicking) for unreadable files, invalid JSON,
  non-decimal or out-of-field coordinates, points that are off-curve or outside
  the prime-order subgroup, an `IC` array whose length does not match
  `nPublic + 1`, non-decimal or oversized public signals, non-canonical public
  signals (`>= r`, which the on-chain verifier would reject), and unknown
  filetypes.
- **Regression tests catch conversion drift** (`cargo test -p circom2soroban`):
  VK, proof, and public-signal outputs are round-tripped back through the real
  `zk` deserializers, plus a hand-derived golden vector pins the public-signal
  byte encoding.

Prototype limit: the point-encoding glue (`g1_from_coords` / `g2_from_coords`)
is duplicated between the converter and `libs/zk/src/test.rs`; the two must stay
in sync, and the round-trip tests exist to catch it if they drift.

## Run Locally

Prerequisites:

- Rust stable.
- Stellar CLI 26.x.
- Node.js.
- `circom` 2.2.x.
- `snarkjs` 0.7.x.
- `circomlib`.

Run `node scripts/check-prereqs.cjs` to check which of these are actually
installed. It prints required vs. found versions for each and exits non-zero
if anything is missing or off the required track. It's a prototype
convenience check, not a hermetic environment validator: it only reads
version strings from whatever is already on PATH (or already `npm install`ed
for `snarkjs`/`circomlib`), it doesn't install or sandbox anything.

### Regenerate circuit artifacts

One command rebuilds both circuit artifact sets (withdrawal and selective
disclosure) from a fresh clone:

```bash
bash scripts/build-circuits.sh
```

It writes the withdrawal compile output to `circuits/build`, the withdrawal
Groth16 dev setup to `circuits/output` (`main_final.zkey`,
`main_verification_key.json`), and the disclosure artifacts to
`circuits/build_disc`. All three directories are gitignored.

Options: `--main` / `--disclosure` / `--all` (default), `--clean` (delete the
generated directories first), `--check` (prerequisites only, builds nothing),
`--dry-run`, and `--pot-power N`. The script fails immediately with install
hints when `circom`, `snarkjs`, or `circomlib` is missing, and it records the
exact `circom` / `snarkjs` / `circomlib` versions it used in a `versions.txt`
next to each artifact set.

Prototype limit: the Groth16 setup this writes is a **single-contributor local
dev setup**, not a production trusted-setup ceremony. Do not ship these as
production keys; see
[Privacy & Compliance Limitations](docs/privacy-compliance-limitations.md).

Install JS dependencies from the parent workspace if needed:

```powershell
cd ..
npm install
```

From this repository:

```powershell
cargo test
cargo build --target wasm32v1-none --release -p privacy-pools
```

Verify the regenerated disclosure proof:

```powershell
npx snarkjs groth16 verify `
  circuits\build_disc\disc_vk.json `
  circuits\build_disc\public.json `
  circuits\build_disc\proof.json
```

Run a fresh patched testnet flow:

```powershell
.\scripts\live_testnet_e2e.ps1
```

The script deploys if no `-ContractId` is supplied. To reuse the current live
contract:

```powershell
.\scripts\live_testnet_e2e.ps1 `
  -ContractId CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT
```

## Authentication

The web app uses Supabase Auth for production sign up, sign in, OAuth redirect,
password reset, session persistence, and sign out. Browser code only receives
the Supabase URL and anon/publishable key. Do not use or expose a service-role
key in `site/`.

Create a Supabase project, enable Email auth, and enable Google/GitHub providers
only after their OAuth client IDs and redirect URLs are configured in Supabase.
Apply the profile table and RLS migration:

```powershell
# Option A: Supabase SQL editor
# Paste supabase/migrations/20260620150000_create_profiles.sql and run it.

# Option B: Supabase CLI, after installing and logging in
supabase link --project-ref <project-ref>
supabase db push
```

Configure deployment variables:

```text
SETU_SUPABASE_URL=https://<project-ref>.supabase.co
SETU_SUPABASE_ANON_KEY=<anon-or-publishable-key>
```

For local static testing, either set those variables before running the site or
copy `site/auth-config.example.js` to `site/auth-config.js` and replace the
placeholder values. `site/auth-config.js` is ignored so real deployment config
does not get committed.

```powershell
cd site
$env:SETU_SUPABASE_URL="https://<project-ref>.supabase.co"
$env:SETU_SUPABASE_ANON_KEY="<anon-or-publishable-key>"
npm run build
npm run dev
```

If the variables are missing, the auth forms stay disabled and the page shows a
configuration warning instead of opening an unauthenticated workspace.

## Verification Key Commitments

The pool stores its Groth16 verification keys as opaque bytes, so an auditor had
no cheap way to check which key a deployment verifies with. The contract now
exposes a domain-separated SHA-256 commitment for each key —
`get_vk_commitment()` for the withdrawal key and
`get_disclosure_vk_commitment()` for the disclosure key — and
`set_disclosure_vk` emits the commitment as a `("dvk", "set")` event.

A commitment is a comparison handle, not a proof: it confirms the key you hold is
the key the contract holds, and says nothing about whether the setup behind it
was trustworthy. Recompute it locally from the circuit artifacts and compare —
see [Verification Key Commitments](docs/vk-commitments.md).

## Site CI

`.github/workflows/site-ci.yml` runs `npm run smoke` in `site/` on pushes to
`main` and on pull requests. The smoke check verifies that required site files
exist, syntax-checks the site scripts, generates the auth config when
`auth-config.js` is absent (disabled mode when Supabase variables are unset; an
existing local file is preserved, and a file the run generated is removed
afterwards), resolves local references in `index.html`, and boots `server.cjs`
for a request round trip. It is a static and smoke-level
check for this prototype, not a browser test suite. Run it locally with:

```powershell
cd site
npm run smoke
```

## Site Deployment

`site/` is a dependency-free static bundle deployed to Vercel; there is no site
backend. The reproducible deploy command, the Supabase environment variables the
build consumes, the explicit static/mock/live inventory of what a deployment
actually serves, and the rollback procedure are documented in
[Site Deployment](docs/SITE-DEPLOYMENT.md).

```powershell
cd site
npm install
$env:SETU_SUPABASE_URL="https://<project-ref>.supabase.co"
$env:SETU_SUPABASE_ANON_KEY="<anon-or-publishable-key>"
npm run build
npm run smoke
npx vercel --prod
```

Without `SETU_SUPABASE_URL` and `SETU_SUPABASE_ANON_KEY` the deployed bundle is a
static page and Supabase auth stays disabled — the site shows a configuration
warning rather than implying a live backend.

## Project Structure

```text
contract/                  Soroban pool + disclosure verifier
libs/zk/                   BLS12-381 Groth16 verifier and serializers
libs/zk/testdata/public_signals/
                           Fixture signal orders pinned by `cargo test -p zk`
libs/zk/testdata/receipt_tags.json
                           Pinned v2 auditor-tag derivation (nonce/key behavior)
libs/lean-imt/             Lean incremental Merkle tree
cli/circom2soroban/        snarkjs artifact conversion
cli/coinutils/             note generation and witness input generation
circuits/main.circom       withdrawal proof circuit
circuits/disclosure.circom selective-disclosure receipt circuit
docs/evidence/README.md    Submission evidence: live testnet, local proof, mock
docs/denominations.md    Per-pool denomination design + privacy-set tradeoffs
docs/vk-commitments.md   VK commitment scheme + how to recompute it
docs/public-signal-serialization.md
                           Proof/PublicSignals wire format + signal order
scripts/live_testnet_e2e.ps1
site/                      Supabase-authenticated web app
docs/SITE-DEPLOYMENT.md    Vercel deploy path, env vars, rollback
supabase/migrations/       Profiles table, trigger, and RLS policies
```

## Integration Boundaries

For the full accounting of what the proofs do and do not guarantee — including
why the receipt does not prove recipient/purpose were committed at deposit
time, the zero-root association bypass, and the trusted-setup caveat — see
[Privacy & Compliance Limitations](docs/privacy-compliance-limitations.md).
For Proof / PublicSignals wire bytes and circuit signal ordering, see
[Public Signal Serialization](docs/public-signal-serialization.md).

- Fiat on-ramp and INR off-ramp are product-story stubs, not live anchor
  integrations.
- Supabase Auth is wired for real accounts, but a live Supabase project and
  deployment environment variables must be configured before public sign in is
  enabled.
- Testnet native asset is used as the testnet asset.
- The trusted setup is local/staging-only and not production-secure.
- There is no relayer, so gas metadata privacy is future work.
- Withdrawal gas privacy is a design-only proposal; see [Relayer Flow Design](docs/relayer-flow.md). No relayer is implemented or tested.

## Future Work

- Bind recipient and purpose into the deposit commitment.
- Add authenticated auditor registry or verifier-key commitments.
- Enforce per-receipt nonce freshness in the receipt circuit (the v2 format
  already separates receipts by `receiptNonce`; see the disclosure circuit
  notes for the honest limit — prover-side discipline, not a proof guarantee).
- Implement the relayer flow described in [Relayer Flow Design](docs/relayer-flow.md) (tracked as follow-up tasks).
- Variable withdrawal amounts. Fixed denominations are configurable per pool
  (see [Denominations](docs/denominations.md)), but each denomination is a
  separate pool with its own anonymity set.
- Replace local trusted setup with a real ceremony.
- Integrate real Stellar anchors for SEP-24/SEP-31 production corridors.

## License And Attribution

Base privacy-pool implementation: `ymcrcat/soroban-privacy-pools`, MIT.

Setu additions are active-development code. This is not audited production
software yet and is not legal, compliance, or financial advice.

Relayer design notes in [Relayer Flow Design](docs/relayer-flow.md) are a proposal only and make no implementation claim.
