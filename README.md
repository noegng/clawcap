# ClawCap — Bounded, Unbypassable Operational Clawback on Stellar

> **Even when two authorized officers agree, they cannot claw back 101 units on a dispute capped at 100.**

**[Live Testnet Verifier (no wallet required)](https://noegng.github.io/clawcap/)** · Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30).

---

## Why Classic Multisig Is Not Enough

Regulated asset issuers on Stellar (tokenized deposits, digital vouchers, compliant stablecoins — see [SDF Q3 2026 report on U.S. Bank's freeze & clawback pilot](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work)) enable **clawback** to recover funds in case of error, fraud, or dispute.

Today, clawback is **all-or-nothing**: a multisig controls *who* signs, never *how much* or *how many times*.

| Check on a 100-unit dispute (holder starts with 500) | Classic Issuer / Multisig (`UNCAPUSD`) | **ClawCap (`BONUSD`)** |
|---|---|---|
| Typo or over-recovery of **101** | **Executes** (`500 → 399`) · [Testnet tx](https://stellar.expert/explorer/testnet/tx/549f9093d4cc7a4732e24cd18af8fce7e485602bdca30e2b11d6dff49a39ca4b) | **Blocked** (`Error(Contract, #11) ExceedsCaseCap`) |
| Authorized recovery of **100** (2/2 quorum) | Executes | **Executes once** (`500 → 400`) · [Testnet tx](https://stellar.expert/explorer/testnet/tx/a42c74f64a5b341327ac74ce37f2f3e8b9f83de0ee04ead98888dd07ee0ee0fb) |
| Replayed **+1** on the same dispute | **Executes again** | **Blocked** (`Error(Contract, #11) ExceedsCaseCap`) |
| Direct Classic `ClawbackOp` bypass | **Executes** | **Blocked** (`tx_bad_auth`, `master_weight = 0`) |

```mermaid
flowchart LR
  Opener["Opener (Role 1)"] -->|"open_case(#42, target, cap=100)"| ClawCap["ClawCap Contract (Immutable SAC Admin)"]
  Exec["Executor A + B (Role 2, 2/2 Quorum)"] -->|"execute_clawback(101)"| Reject["BLOCKED (#11 ExceedsCaseCap)"]
  Exec -->|"execute_clawback(100)"| ClawCap
  ClawCap -->|"used += 100, then sac.clawback(100)"| SAC["BONUSD SAC (500 -> 400)"]
  Issuer["Classic Issuer (master_weight = 0)"] -.->|"ClawbackOp bypass"| ClassicReject["BLOCKED (tx_bad_auth)"]
```

---

## Verify Live on Stellar Testnet in 1 Command (Zero Keys Needed)

```bash
git clone https://github.com/noegng/clawcap.git
cd clawcap
pnpm install
pnpm verify
```

`pnpm verify` reads [`deployments/testnet.json`](deployments/testnet.json) and [`deployments/testnet-proof.json`](deployments/testnet-proof.json), queries **Horizon** and **Soroban RPC** live, and independently checks **7/7 proofs**:
1. Zero Stellar secret keys (`S...`) in deployment artifacts.
2. Classic issuer account permanently locked (`master_weight = 0`, `active_signers = 0`).
3. `sac.admin()` equals the deployed `ClawCap` contract ID.
4. `100 BONUSD` clawback transaction confirmed on-chain & holder's live balance dropped `500 → 400 BONUSD`.
5. Live RPC simulation `execute_clawback(101 BONUSD)` fails with `Error(Contract, #11)`.
6. Live RPC simulation `execute_clawback(+1 BONUSD)` replay fails with `Error(Contract, #11)`.
7. **Side-by-side baseline**: on `UNCAPUSD` (standard issuer without ClawCap), `101 UNCAPUSD` succeeded (`500 → 399`).

*(If Stellar Testnet resets or the case expires after ledger `6950571`, run `pnpm demo:setup` to deploy a fresh instance via Friendbot in ~90 s.)*

### Local Test Suites & Live Browser Verifier

```bash
cargo test                             # 23 Soroban contract invariant tests (unit + real test SAC)
pnpm test                              # 14 TypeScript verification core tests
pnpm --dir web install && pnpm web:dev # Static live browser verifier (auto-runs 7/7 + interactive RPC simulator)
pnpm demo:setup                        # Deploy a brand-new BONUSD + UNCAPUSD + ClawCap on Testnet
```

**Prerequisites**: Node.js ≥ 22, `pnpm` (v10–12). Rust (`wasm32v1-none`) & `stellar-cli` 30.x are only needed to run `cargo test` or rebuild `.wasm`.

---

## Live Testnet Evidence (Protocol 30)

| Artifact | Value / Link |
|---|---|
| Protected Asset (`BONUSD`) | Issued by [`GBLOOC...3SYT`](https://stellar.expert/explorer/testnet/account/GBLOOCGAG64MPKAPC5KP4L7TYKKN7LUNZ22R46G3OJS3ZIRQ5UW73SYT) (`master_weight = 0`, `0` active signers) |
| SAC Contract | [`CCFCQX...QLNR`](https://stellar.expert/explorer/testnet/contract/CCFCQXWBCKPEYCQUGRZPOSW2IH6ZPOIGA6N4VJQWUDW5GC6BIHLTQLNR) (`admin = ClawCap`) |
| ClawCap Contract | [`CDFALD...5VHY`](https://stellar.expert/explorer/testnet/contract/CDFALDCDHNUV5YRZP3U75REJO6LNIL2GA6OWBGYVC2V6QKBWMT6U5VHY) |
| Open Case `#42` (`cap = 100 BONUSD`, expiry `6950571`) | [`d12638...84b2`](https://stellar.expert/explorer/testnet/tx/d12638895011ed6bef345d143180ba4d1f7185ddc892903ae3b86392a20d84b2) |
| Execute `101 BONUSD` | **Blocked** (`Error(Contract, #11) ExceedsCaseCap`), balance unchanged (`500 BONUSD`) |
| Execute `100 BONUSD` (2/2 quorum) | [`a42c74...e0fb`](https://stellar.expert/explorer/testnet/tx/a42c74f64a5b341327ac74ce37f2f3e8b9f83de0ee04ead98888dd07ee0ee0fb) (ledger `6350573`, balance `500 → 400 BONUSD`) |
| Replay `+1 BONUSD` | **Blocked** (`Error(Contract, #11) ExceedsCaseCap`), balance unchanged (`400 BONUSD`) |
| Classic `ClawbackOp` bypass | **Blocked** (`tx_bad_auth`, issuer locked) |
| Wrong-role `open_case` by `executorA` | **Blocked on-chain** ([`3414b1...2e02`](https://stellar.expert/explorer/testnet/tx/3414b1acd2048ecb5e3ea79a2ae30f2ede0ce6630153aac05328c6d87a3c2e02)) |
| **Baseline (no ClawCap)** `101 UNCAPUSD` | **Succeeded** ([`549f90...ca4b`](https://stellar.expert/explorer/testnet/tx/549f9093d4cc7a4732e24cd18af8fce7e485602bdca30e2b11d6dff49a39ca4b), ledger `6350579`, balance `500 → 399 UNCAPUSD`) |

---

## Architecture & Security Invariants

| Feature | Stellar Primitive | Code |
|---|---|---|
| Protocol-level clawback on a standard asset | Classic `AUTH_REVOCABLE \| AUTH_CLAWBACK_ENABLED` + SAC (`CAP-46-06`) | [`scripts/setup-and-demo.ts`](scripts/setup-and-demo.ts) |
| Contract-enforced admin policy | `sac.set_admin(clawcap)` + `token::StellarAssetClient::clawback` | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Elimination of Classic issuer bypass | `SetOptions(masterWeight: 0)` verified on Horizon | [`scripts/lib/verify-core.ts`](scripts/lib/verify-core.ts) |
| Per-case cap, anti-replay, rolling window, expiry | Persistent Soroban storage + checks-effects-interactions | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Role separation & 2/2 execution quorum | `require_auth()` on distinct `Address`es (G-accounts or custom accounts) | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |

See [`CONTRACTS.md`](CONTRACTS.md) for the frozen interface and error code specification (`1..=11`).

### Security Invariants (all tested in `cargo test`)
1. **Strict cap & anti-replay**: `amount > 0` and `used + amount <= cap` (`101` and `+1` fail with `#11`).
2. **Role separation**: `opener`, `executor_a`, `executor_b` must be distinct; executors cannot open cases, opener cannot execute.
3. **2-of-2 quorum**: `execute_clawback` fails if either `executor_a` or `executor_b` does not authorize.
4. **Immutable bounds & expiry**: `cap <= max_case_cap`, rolling `max_window_cap` per target, unique `case_id`, `ledger <= expiry_ledger`.
5. **No backdoors**: `init` runs once; no `upgrade`, `set_admin`, or `mint` methods exist; Classic issuer is locked.

---

## Regulatory Fit & Production Path

ClawCap models **on-chain operational due process** for day-to-day dispute/error recoveries, not a way to block lawful court orders:
- **Minting (`mint`)**: this demo locks the Classic issuer after pre-minting a fixed supply so the judge can audit a zero-backdoor contract in 5 minutes. A production issuer retains minting by adding a separate `minter`-gated `mint()` entry point inside the SAC admin contract (distinct from `opener` and `executors`).
- **Account freeze (`set_authorized`)**: a production issuer would similarly expose a role-gated, time-bounded `set_authorized()` path through the same SAC admin contract rather than leaving Classic keys unlocked.
- **Court orders above `max_case_cap`**: a production deployment adds a dedicated **escalation lane** (e.g., higher quorum + public timelock + on-chain order hash) so routine operations remain strictly capped while lawful seizures remain executable with full auditability.

## Honest Limits

- **Clawback burns units**: on Stellar, `clawback` destroys recovered units; it does not automatically refund a third party.
- **Funds already moved**: if a holder transfers funds away before execution, those units are out of reach on that account.
- **Collusion across all roles**: if `opener`, `executor_a`, and `executor_b` all collude, they can open cases up to `max_window_cap` per rolling window.
- **Testnet assets**: `BONUSD` and `UNCAPUSD` are synthetic testnet assets with no real value.

## License

MIT — see [`LICENSE`](LICENSE).
