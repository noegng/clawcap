# ClawCap — the payout that was paid twice

> **Kofi earned 400 BONUSD. A payroll bug paid him 100 twice. With ClawCap, even two officers cannot take 101 back — or touch his 400.**

**[Live app → noegng.github.io/clawcap](https://noegng.github.io/clawcap/)** · no wallet, no keys, runs against the real contract on Stellar testnet · Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30).

## For judges, 60 seconds

[![The "Your turn" scene: the claw tries to take more and the live contract blocks it](docs/comic-your-turn.png)](https://noegng.github.io/clawcap/)

1. **Open the [live app](https://noegng.github.io/clawcap/).** It opens on a 7-scene pixel-art story about Kofi, a delivery courier paid twice by mistake. Click the picture, or press Space, Enter or the arrow keys.
2. **Scene 4, "Your turn": pick an attack.** *Grab everything* (500), *Take a little extra* (101) or *Run the script again* (+1). Each click is a live Soroban `simulateTransaction` of `execute_clawback` against the deployed contract; nothing is signed. The claw hits the shield and the stamp shows the testnet answer, **`Error(Contract, #11) ExceedsCaseCap`** (hover the stamp for the ledger and latency). If the RPC is down, the stamp says so and shows the result recorded at setup; it never fakes a success.
3. **Every other stamp links to real data:** scene 3 to the 101 clawback that *succeeded* on a plain issuer (`UNCAPUSD`, [`549f90…ca4b`](https://stellar.expert/explorer/testnet/tx/549f9093d4cc7a4732e24cd18af8fce7e485602bdca30e2b11d6dff49a39ca4b)), scene 5 to the one 100 recovery signed 2-of-2 ([`a42c74…e0fb`](https://stellar.expert/explorer/testnet/tx/a42c74f64a5b341327ac74ce37f2f3e8b9f83de0ee04ead98888dd07ee0ee0fb)), scene 6 to a live Horizon read of the locked issuer (`master_weight = 0`). Both transactions are re-checked live on Horizon when the scene opens.
4. **For engineers: click `Skip to proof →`** (always visible) or `See the proof` at the end. The proof view runs the same 7 checks as `pnpm verify` in the browser, with the live attack journal and explorer links.

Prefer a terminal? `git clone https://github.com/noegng/clawcap.git && cd clawcap && pnpm install && pnpm verify` runs the same 7 checks with no account and no secret.

---

## The problem, as a story

Kofi is paid in BONUSD, a regulated payroll stablecoin on Stellar. This month he earned **400**. A retry bug in the payroll script sent the last batch twice, so his wallet holds **500 = 400 earned + 100 duplicate**.

The issuer must take back the 100. On Stellar, the tool for that is **clawback**: the issuer removes units from a holder's balance and they are burned. For a duplicate payout, burning is exactly right. The extra 100 is a liability the issuer never owed; destroying it restores the books. Nobody needs a refund, because nobody is owed one.

The trouble is that clawback is all-or-nothing. Whoever holds the issuer's keys can claw back **any amount, any number of times**. A multisig decides *who* signs, never *how much*. One extra digit, one re-run of the script, and Kofi loses wages he earned.

**Who pays for that risk:** every regulated issuer of payroll tokens, stablecoins or tokenized deposits that must keep clawback switched on for compliance. That is no longer hypothetical: [SDF's Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work) describes U.S. Bank testing freeze and clawback on Stellar.

**ClawCap** makes clawback bounded and auditable:

- **Support** opens case `#42` against Kofi's account, capped at **100**.
- **Finance + Compliance** must both sign to execute it (2-of-2).
- The contract allows `used + amount <= cap`, once. 101 fails. A replay of +1 fails. 500 fails.
- The Classic issuer key is locked (`master_weight = 0`), so nobody can go around the contract.

*(Support, Finance and Compliance are illustrative names for the `opener`, `executor_a` and `executor_b` addresses. Swiftlane, the delivery platform in the web story, stands for the issuer.)*

## Before and after

Same holder, same 500 balance, same intent: recover a 100 duplicate.

| Attempt on Kofi's 500 | Plain issuer, no cap (`UNCAPUSD`) | **ClawCap (`BONUSD`)** |
|---|---|---|
| Recover the **100** duplicate | Executes | **Executes once**, Finance + Compliance cosign (`500 → 400`) · [tx `a42c74…e0fb`](https://stellar.expert/explorer/testnet/tx/a42c74f64a5b341327ac74ce37f2f3e8b9f83de0ee04ead98888dd07ee0ee0fb) |
| **101** (1% typo) | **Executes** (`500 → 399`) · [tx `549f90…ca4b`](https://stellar.expert/explorer/testnet/tx/549f9093d4cc7a4732e24cd18af8fce7e485602bdca30e2b11d6dff49a39ca4b) | **Blocked** · `Error(Contract, #11) ExceedsCaseCap` |
| Re-run the script (**+1** replay) | Executes again | **Blocked** · `#11` |
| Take all **500** | Executes | **Blocked** · `#11` |
| Skip the contract: Classic `ClawbackOp` | Executes | **Blocked** · `tx_bad_auth` (`master_weight = 0`) |

```mermaid
flowchart LR
  Support["Support (opener)"] -->|"open_case(#42, Kofi, cap = 100)"| ClawCap["ClawCap contract<br/>immutable SAC admin"]
  Officers["Finance + Compliance<br/>(2/2 quorum)"] -->|"execute_clawback(100)"| ClawCap
  Officers -->|"101 · +1 · 500"| Blocked["BLOCKED<br/>#11 ExceedsCaseCap"]
  ClawCap -->|"used += 100, then sac.clawback(100)"| SAC["BONUSD SAC<br/>Kofi: 500 → 400"]
  Issuer["Classic issuer<br/>master_weight = 0"] -.->|"ClawbackOp"| Bad["BLOCKED<br/>tx_bad_auth"]
```

## Verify it yourself in one command

```bash
pnpm install && pnpm verify
```

`pnpm verify` reads [`deployments/testnet.json`](deployments/testnet.json) and [`deployments/testnet-proof.json`](deployments/testnet-proof.json), then queries Horizon and Soroban RPC live:

1. No Stellar secret key (`S…`) in the deployment artifacts.
2. Classic issuer locked on Horizon (`master_weight = 0`, `active_signers = 0`).
3. `sac.admin()` equals the deployed ClawCap contract.
4. The 100 BONUSD clawback is confirmed on-chain and Kofi's live balance is 400.
5. Simulating `execute_clawback(101)` fails with `Error(Contract, #11)`.
6. Simulating a `+1` replay fails with `Error(Contract, #11)`.
7. Baseline: on `UNCAPUSD`, a plain issuer clawed back 101 (`500 → 399`).

The case expires at ledger `6950571` (about 35 days after setup). If testnet resets or the case expires, `pnpm demo:setup` deploys a fresh instance through Friendbot in about 90 s.

### Tests and local app

```bash
cargo test                              # 23 Soroban tests: the 5 invariants, positive and negative
pnpm test                               # 14 TypeScript tests for the verification core
pnpm --dir web install && pnpm web:dev  # the live app, locally
```

Node.js ≥ 22 and pnpm are enough for `pnpm verify`. Rust (`wasm32v1-none`) and `stellar-cli` 30.x are only needed for `cargo test` or to rebuild the `.wasm`.

## Testnet evidence (Protocol 30)

| Artifact | Value |
|---|---|
| BONUSD issuer (locked) | [`GBLOOC…3SYT`](https://stellar.expert/explorer/testnet/account/GBLOOCGAG64MPKAPC5KP4L7TYKKN7LUNZ22R46G3OJS3ZIRQ5UW73SYT) · `master_weight = 0`, 0 active signers |
| BONUSD SAC | [`CCFCQX…QLNR`](https://stellar.expert/explorer/testnet/contract/CCFCQXWBCKPEYCQUGRZPOSW2IH6ZPOIGA6N4VJQWUDW5GC6BIHLTQLNR) · `admin = ClawCap` |
| ClawCap contract | [`CDFALD…5VHY`](https://stellar.expert/explorer/testnet/contract/CDFALDCDHNUV5YRZP3U75REJO6LNIL2GA6OWBGYVC2V6QKBWMT6U5VHY) |
| Kofi (holder) | [`GBPUHG…XTVI`](https://stellar.expert/explorer/testnet/account/GBPUHGSLCYSJZULXDBK5NLX6MQIMXGTVO4YSP3RCHJQWKDOHSADRXTVI) |
| Case `#42` opened (cap 100, expiry `6950571`) | [`d12638…84b2`](https://stellar.expert/explorer/testnet/tx/d12638895011ed6bef345d143180ba4d1f7185ddc892903ae3b86392a20d84b2) |
| 101 BONUSD | Blocked · `#11`, balance stays 500 |
| 100 BONUSD, 2/2 | [`a42c74…e0fb`](https://stellar.expert/explorer/testnet/tx/a42c74f64a5b341327ac74ce37f2f3e8b9f83de0ee04ead98888dd07ee0ee0fb) · ledger `6350573`, `500 → 400` |
| +1 replay | Blocked · `#11`, balance stays 400 |
| Classic `ClawbackOp` | Blocked · `tx_bad_auth` |
| Executor tries `open_case` | Failed on-chain · [`3414b1…2e02`](https://stellar.expert/explorer/testnet/tx/3414b1acd2048ecb5e3ea79a2ae30f2ede0ce6630153aac05328c6d87a3c2e02) |
| Baseline: 101 UNCAPUSD, no ClawCap | **Succeeded** · [`549f90…ca4b`](https://stellar.expert/explorer/testnet/tx/549f9093d4cc7a4732e24cd18af8fce7e485602bdca30e2b11d6dff49a39ca4b) · ledger `6350579`, `500 → 399` |

## How it works

| What | Stellar primitive | Code |
|---|---|---|
| Clawback on a standard asset | Classic `AUTH_REVOCABLE \| AUTH_CLAWBACK_ENABLED` + Stellar Asset Contract | [`scripts/setup-and-demo.ts`](scripts/setup-and-demo.ts) |
| Policy enforced by a contract | `sac.set_admin(clawcap)` + `StellarAssetClient::clawback` | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| No way around the contract | `SetOptions(masterWeight: 0)`, checked on Horizon | [`scripts/lib/verify-core.ts`](scripts/lib/verify-core.ts) |
| Per-case cap, anti-replay, rolling window, expiry | Persistent Soroban storage, state updated before the SAC call | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Role separation, 2/2 quorum | `require_auth()` on three distinct addresses | [`contracts/clawcap/src/lib.rs`](contracts/clawcap/src/lib.rs) |
| Live app, zero backend | Horizon REST + Soroban RPC `simulateTransaction` | [`web/src/stellar.ts`](web/src/stellar.ts) |

Interface and error codes (`1..=11`): [`CONTRACTS.md`](CONTRACTS.md).

**Security invariants, each covered by `cargo test`:**

1. **Strict cap, no replay**: `amount > 0` and `used + amount <= cap`; 101 and +1 fail with `#11` and leave the balance unchanged.
2. **Role separation**: `opener`, `executor_a`, `executor_b` must differ; executors cannot open cases, the opener cannot execute.
3. **2-of-2 quorum**: execution fails unless both executors authorize.
4. **Fixed bounds and expiry**: `cap <= max_case_cap`, a rolling `max_window_cap` per target, unique `case_id`, no execution after `expiry_ledger`.
5. **No backdoor**: `init` runs once; there is no `upgrade`, `set_admin` or `mint`; the Classic issuer is locked.

## Regulatory fit and production path

ClawCap covers routine corrections such as duplicate payouts and operator errors. It does not stand in the way of a lawful order.

- **Minting.** The demo pre-mints a fixed supply, then locks the issuer, so a judge can audit a contract with no backdoor in minutes. A production issuer adds a `mint()` entry point gated by a separate `minter` role in the same admin contract.
- **Freezing an account.** Likewise, a role-gated, time-bounded `set_authorized()` path in the admin contract, instead of leaving Classic keys live.
- **Court orders above the cap.** A separate escalation lane (higher quorum, public timelock, on-chain hash of the order) keeps everyday operations capped while lawful seizures stay possible and auditable.

## Honest limits

- **Burn, not refund.** Clawback destroys the recovered units. For a duplicate payout that is the point: it cancels a liability the issuer never owed. It never pays anyone back.
- **Current balance only.** If Kofi spends the duplicate before execution, those units are out of reach; recovery becomes an ordinary payment request.
- **All three roles colluding** can still open cases up to `max_window_cap` per rolling window. The cap bounds the damage; it does not remove trust.
- **Testnet only.** BONUSD and UNCAPUSD are synthetic assets with no value. No user trials have taken place yet.

## License

MIT — see [`LICENSE`](LICENSE).
