# ClawCap — Bounded, Unbypassable Clawback on Stellar

> **Even when two authorized officers agree, they cannot claw back 101 units on a dispute capped at 100.**

Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30).

---

## The problem

Regulated asset issuers on Stellar (tokenized deposits, digital vouchers, compliant stablecoins — such as U.S. Bank's Q3 2026 Stellar pilot) enable **clawback** so they can recover funds in case of error, fraud, or dispute.

Today, clawback is **all-or-nothing**:
- Even behind a classic multisig, signers control *who* approves — never *how much* or *how many times*.
- A typo (`1000` instead of `100`), a replayed order, or compromised officers can drain a holder's entire balance.
- Holders have no on-chain guarantee that recovery is bounded to the disputed amount.

## What ClawCap does

**ClawCap** transfers the asset's Stellar Asset Contract (SAC) administration to an immutable Soroban contract and **permanently locks the Classic issuer account (`master_weight = 0`)**:

1. **Role separation** — an `opener` opens a bounded case (`case_id`, `target`, `cap`, `expiry_ledger`), subject to immutable per-case and rolling-window caps. The `opener` can never execute a clawback.
2. **2-of-2 execution quorum** — `executor_a` and `executor_b` must both authorize `execute_clawback(case_id, amount)`. They can never open a case or raise a cap.
3. **Zero backdoors** — `ClawCap` exposes no `upgrade`, no `set_admin`, and no `mint`. Because the Classic issuer account has `master_weight = 0` and zero active signers, Classic `ClawbackOp` fails with `tx_bad_auth`.

---

## Verify on Stellar Testnet in 1 command (no account or keys needed)

```bash
git clone <repo-url>
cd <repo-dir>
pnpm install
pnpm verify
```

`pnpm verify` reads [`deployments/testnet.json`](deployments/testnet.json) and [`deployments/testnet-proof.json`](deployments/testnet-proof.json), queries **Horizon** and **Soroban RPC** live, and independently checks:
1. No Stellar secret keys (`S...`) exist in the deployment artifacts.
2. The Classic issuer account is permanently locked (`master_weight = 0`, `active_signers = 0`).
3. `sac.admin()` equals the deployed `ClawCap` contract ID.
4. The `100 BONUSD` clawback transaction is confirmed on-chain and the holder's live balance dropped from `500` to `400 BONUSD`.
5. Live RPC simulation of `execute_clawback(case_id, 101 BONUSD)` fails with `Error(Contract, #11)` (`ExceedsCaseCap`).
6. Live RPC simulation of `execute_clawback(case_id, 1 BONUSD)` replay fails with `Error(Contract, #11)` (`ExceedsCaseCap`).

To run the full test suites locally or deploy a fresh testnet instance via Friendbot:

```bash
cargo test          # 23 Soroban contract invariant tests (unit + real test SAC)
pnpm test           # 13 TypeScript verification core tests
pnpm demo:setup     # Deploy a brand-new BONUSD + ClawCap on Testnet and run all 6 proofs
```

**Prerequisites**: Rust (`wasm32v1-none`), `stellar-cli` 30.x (only to rebuild `.wasm`), Node.js ≥ 22, `pnpm`.

---

## Live Testnet Evidence (Protocol 30)

| Artifact | Value / Link |
|---|---|
| Asset | `BONUSD` issued by [`GB23DW...J5SV`](https://stellar.expert/explorer/testnet/account/GB23DWBYJZSSOKCK4ZVEJILBJ4O4DBPPBE74MFVVWIFZJDOX4U63J5SV) (`master_weight = 0`, 0 active signers) |
| SAC Contract | [`CASNDN...RTAO`](https://stellar.expert/explorer/testnet/contract/CASNDNHKWJXJWVFCOENIDXHJ5BBBJZQGXAH5SQ7ZNAA53N77J5O7RTAO) (`admin = ClawCap`) |
| ClawCap Contract | [`CBHYV4...O2JB`](https://stellar.expert/explorer/testnet/contract/CBHYV4BY6OXZ4O6HT4NKPEZWGO6TVOM5O4UBEOA3S5IT7AJPFC6ZO2JB) |
| Open Case `#42` (cap `100 BONUSD`) | [`3219b3...7bbe`](https://stellar.expert/explorer/testnet/tx/3219b3f0447b6c4eed5f574d1af588a64849155f2d9afa3863c644e8375a7bbe) |
| Execute `101 BONUSD` | Rejected (`Error(Contract, #11) ExceedsCaseCap`), balance unchanged (`500 BONUSD`) |
| Execute `100 BONUSD` (2/2 quorum) | [`fb567d...d637`](https://stellar.expert/explorer/testnet/tx/fb567d9d1b323ffad48f1abb856b8ece046efc8bece8fe203a4a0fea47bcd637) (ledger `6350292`, balance `500 → 400 BONUSD`) |
| Replay `+1 BONUSD` | Rejected (`Error(Contract, #11) ExceedsCaseCap`), balance unchanged (`400 BONUSD`) |
| Classic `ClawbackOp` bypass | Rejected (`tx_bad_auth`, issuer locked) |
| Wrong-role `open_case` by `executorA` | Rejected on-chain (`bf75b8...3b9d`) |

---

## Architecture & Stellar Primitives

| Feature | Stellar Primitive | Code |
|---|---|---|
| Protocol-level clawback on a standard asset | Classic `AUTH_REVOCABLE \| AUTH_CLAWBACK_ENABLED` + SAC (`CAP-46-06`) | [`scripts/setup-and-demo.ts`](scripts/setup-and-demo.ts) |
| Contract-enforced admin policy | `sac.set_admin(clawcap)` + `token::StellarAssetClient::clawback` | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Elimination of Classic issuer bypass | `SetOptions(masterWeight: 0)` verified on Horizon | [`scripts/lib/verify-core.ts`](scripts/lib/verify-core.ts) |
| Per-case cap, anti-replay, rolling window, expiry | Persistent Soroban storage + checks-effects-interactions | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Role separation & 2/2 execution quorum | `require_auth()` on distinct `Address`es (G-accounts or custom accounts) | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |

See [`CONTRACTS.md`](CONTRACTS.md) for the full frozen interface and error code specification (`1..=11`).

### Security Invariants (all tested in `cargo test`)
1. **Strict cap & anti-replay**: `amount > 0` and `used + amount <= cap` (`101` and `+1` fail with `#11`).
2. **Role separation**: `opener`, `executor_a`, `executor_b` must be distinct; executors cannot open cases, opener cannot execute.
3. **2-of-2 quorum**: `execute_clawback` fails if either `executor_a` or `executor_b` does not authorize.
4. **Immutable bounds & expiry**: `cap <= max_case_cap`, rolling `max_window_cap` per target, unique `case_id`, `ledger <= expiry_ledger`.
5. **No backdoors**: `init` runs once; no `upgrade`, `set_admin`, or `mint` methods exist; Classic issuer is locked.

---

## Honest Limits

- **Clawback burns units**: on Stellar, `clawback` destroys recovered units; it does not automatically refund a third party.
- **Funds already moved**: if a holder transfers funds away before execution, those units are out of reach on that account.
- **Fixed supply in this demo**: locking the Classic issuer prevents further Classic minting; a production issuer needing ongoing minting would expose a separate `minter`-gated method.
- **Collusion across all roles**: if `opener`, `executor_a`, and `executor_b` all collude, they can open cases up to `max_window_cap` per rolling window.
- **Testnet asset**: `BONUSD` is a synthetic testnet asset with no real value.

## License

MIT — see [`LICENSE`](LICENSE).
