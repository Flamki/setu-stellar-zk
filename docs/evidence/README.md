# Submission Evidence

One page for reviewers: what Setu claims, how strong the evidence is, and where
the code lives. Setu is an unaudited testnet prototype. For what the proofs do
and do not establish, read
[Privacy & Compliance Limitations](../privacy-compliance-limitations.md).

| Label | Meaning | How to check it |
| ----- | ------- | --------------- |
| **Live testnet** | Happened on Stellar testnet | Open the transaction, or read the contract |
| **Local proof** | Reproducible from this repository | Run the command |
| **Product mock** | UI or story only, nothing behind it | Do not count it as evidence |

## Live testnet

Contract:
[`CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT`](https://stellar.expert/explorer/testnet/contract/CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT)
([open in Stellar Lab](https://lab.stellar.org/r/testnet/contract/CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT)),
deployed 2026-06-17. Every transaction below succeeded; last checked 2026-12-20.

| Claim | Transaction | Code |
| ----- | ----------- | ---- |
| Contract code was uploaded | [`c9c8ed3e…`](https://stellar.expert/explorer/testnet/tx/c9c8ed3e1f6b988b76b29526967195aec4b135dc4bc29ad6fabde0073f701b51) | [`contract/src/lib.rs`](../../contract/src/lib.rs) |
| Pool was deployed with a withdrawal key | [`3b9a86af…`](https://stellar.expert/explorer/testnet/tx/3b9a86af7273750b54324c96fb3129a7677f59b7eb288b3c5de6dfe60abb019a) | `__constructor` in [`lib.rs`](../../contract/src/lib.rs) |
| A note was deposited | [`adf90170…`](https://stellar.expert/explorer/testnet/tx/adf901702fea3fcd09e0b8a94d19388d23d7579d05cbe8f7210b30489f9eb458) | `deposit` in [`lib.rs`](../../contract/src/lib.rs) |
| The admin set the association root | [`709cf0d7…`](https://stellar.expert/explorer/testnet/tx/709cf0d7530259e33b0af6ba0aa46d811947b1aa71a33f66042e275dfaafa938) | `set_association_root` in [`lib.rs`](../../contract/src/lib.rs) |
| A Groth16 proof was verified on-chain and paid out 100 testnet XLM | [`6d19b21f…`](https://stellar.expert/explorer/testnet/tx/6d19b21f5f96ac4237ce85882c81c9d991cd88cfb4859fd59c359b28463cfb9a) | `withdraw` in [`lib.rs`](../../contract/src/lib.rs), [`libs/zk`](../../libs/zk/src/lib.rs), [`main.circom`](../../circuits/main.circom) |
| A disclosure verification key was installed | [`d35c95b0…`](https://stellar.expert/explorer/testnet/tx/d35c95b0c65ddaedee2b85cd52a5d248571abb36d56c42c3599235ef8d64c6e0) | `set_disclosure_vk` in [`disclosure.rs`](../../contract/src/disclosure.rs) |

The contract's storage confirms the spend. `get_nullifiers` returns
`4acc5489ab80200caae1eca0b44dd2335e92931ff51e358e4fc7381378367816`, the first
public signal of the withdrawal. Read it yourself (no transaction is sent; any
funded testnet identity works as the source):

```bash
stellar contract invoke --network testnet --source <identity> --send=no \
  --id CDXLQFYQJVDXBZDI5QVYRAM5TGPMZQWS424FCQWYVNGSKSSHPU6XXAXT -- get_nullifiers
```

**Limits of this deployment:**

- **It is older than the code on `main`.** It has no `get_denomination`,
  `get_vk_commitment` or `get_disclosure_vk_commitment`, and its withdrawal
  emitted no event. Those features have local evidence only.
- **It holds a v1 disclosure key** (four public signals). Receipts from the
  current five-signal circuit cannot verify on it.
- **No `verify_disclosure` transaction exists.** See
  [recorded results](#recorded-results-without-a-transaction).
- **It does not demonstrate privacy.** One account deployed, deposited,
  administered and withdrew, and the pool held a single note.

Testnet is reset from time to time. If these links stop resolving, the evidence
is gone until `scripts/live_testnet_e2e.ps1` is run again and this page updated.

## Local proof

`cargo test --workspace --no-fail-fast` runs every test named here. They use a
local Soroban test environment, not testnet. The tests in this table passed on 2026-12-20
with Rust 1.88.0; Rust 1.99 could not build the pinned `ethnum` dependency.

| Claim | Evidence | Code |
| ----- | -------- | ---- |
| A valid withdrawal proof pays out; a wrong one does not | `test_deposit_and_withdraw_correct_proof`, `test_deposit_and_withdraw_wrong_proof` | [`lib.rs`](../../contract/src/lib.rs) |
| A nullifier cannot be spent twice | `test_reuse_nullifier` | [`lib.rs`](../../contract/src/lib.rs) |
| Non-canonical public signals are rejected | `test_withdraw_rejects_noncanonical_public_signal` | [`libs/zk`](../../libs/zk/src/lib.rs) |
| The association root must be set and must match | `test_withdraw_requires_association_root`, `test_withdraw_association_root_mismatch` | [`lib.rs`](../../contract/src/lib.rs) |
| `verify_disclosure` rejects unspent nullifiers and malformed input | `test_verify_disclosure_rejects_unspent_nullifier`, `test_verify_disclosure_rejects_malformed_public_signals` | [`disclosure.rs`](../../contract/src/disclosure.rs) |
| A fresh receipt nonce changes the auditor tag | `test_receipt_tag_nonce_separates_repeated_disclosures` | [`disclosure.circom`](../../circuits/disclosure.circom) |
| Each pool pays only its own denomination | `a_valid_proof_for_a_different_amount_is_rejected_before_any_payout` | [`lib.rs`](../../contract/src/lib.rs) |
| snarkjs artifacts convert to the on-chain format | `proof_conversion_roundtrips_through_zk`, `public_golden_vector` | [`circom2soroban`](../../cli/circom2soroban/src/main.rs) |

**Gap: no local test shows a valid receipt being accepted.**
`test_verify_disclosure_success` currently fails. Its setup withdrawal is
refused, so no nullifier is spent and `verify_disclosure` returns `false`. The
two `test_verify_disclosure_rejects_tampered_*` tests share that setup, so they
pass without testing tampering and are not counted as evidence here.

To build the circuits and keys yourself, install `circom`, `snarkjs` and
`circomlib`, then run [`scripts/build-circuits.sh`](../../scripts/build-circuits.sh).
The keys come from a single-contributor development setup and are not
production-secure.

### Recorded results without a transaction

The team recorded these from the June 2026 run. The proof files were not
committed, so a reviewer cannot re-check them from this repository:

- `snarkjs groth16 verify` returned `OK!` for the v1 disclosure proof.
- `verify_disclosure` returned `true` for the valid receipt and `false` for a
  tampered one. These were read-only calls, so the ledger has no record of them.

## Product mock

| What you see | What is behind it | Code |
| ------------ | ----------------- | ---- |
| Landing page "ZK-SNARK Simulator" | Timers and fixed text. It computes no proof and contacts no network, even where the log says `confirmed!` or `TRUE` | `runZKSimulator` in [`site/app.js`](../../site/app.js) |
| Workspace "Private transfer generated" and "Withdrawal is confirmed" | Fixed messages. No transfer is created and no status is fetched | [`site/app.js`](../../site/app.js) |
| Workspace verification results, payout card and claim code | Static HTML. The transaction links beside them are real | [`site/index.html`](../../site/index.html) |
| Fiat on-ramp, INR off-ramp, anchors | Not integrated | [Anchor status](../privacy-compliance-limitations.md#anchor-and-off-ramp-status-mock) |
| Relayer and gas privacy | Design only | [Relayer design](../relayer-withdrawal-design.md) |

Sign-in is real code using Supabase Auth, but it stays disabled until a project
is configured. See [Site Deployment](../SITE-DEPLOYMENT.md).

## Screenshots

Captured 2026-12-20.

**Live testnet:** the withdrawal transaction. The empty result `[]` is the
contract's success value.

![Stellar Expert page for the successful withdraw transaction](testnet-withdrawal-tx.png)

**Live testnet:** the contract and its latest calls.

![Stellar Expert page for the Setu contract](testnet-contract.png)

**Product mock:** the landing page simulator after a run. Everything shown is
scripted.

![Setu landing page simulator showing a scripted Verified result](mock-site-simulator.png)

## Keeping this page honest

`node scripts/docs-check.cjs` runs in CI. It fails if a label or limit is
removed, a linked file, function or test no longer exists, or the contract and
transaction IDs differ from the root README. It does not contact testnet.
