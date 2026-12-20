# ClawCap — the payout that was paid twice

> **Kofi earned 400 BONUSD. A payroll bug paid him 100 twice. With ClawCap, even two officers cannot take 101 back — or touch his 400.**

**[Live app → noegng.github.io/clawcap](https://noegng.github.io/clawcap/)** · no wallet, no keys, runs against the real contract on Stellar testnet · Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30).

**Try [Grab everything](https://noegng.github.io/clawcap/#scene-4).** Expect **Blocked**. Compare the [failed 500 attempt](https://stellar.expert/explorer/testnet/tx/6a58360eed037c380e8b816aed78789ab493b17131a49fc204646aaed5b47e78) with the [successful 100 recovery](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf). Kofi is a fictional courier. The testnet transfers are real.

## For judges, 60 seconds

[![The "Your turn" scene: the claw tries to take more and the live contract blocks it](docs/comic-your-turn.png)](https://noegng.github.io/clawcap/)

1. **Open the [live app](https://noegng.github.io/clawcap/).** It opens on a 7-scene pixel-art story about Kofi, a delivery courier paid twice by mistake. Click the picture, or press Space, Enter or the arrow keys.
2. **Scene 4, "Your turn": pick an attack.** *Grab everything* (500), *Take a little extra* (101) or *Run the script again* (+1). Each click is a live Soroban `simulateTransaction` of `execute_clawback` against the deployed contract; nothing is signed. The claw hits the shield and the stamp shows the testnet answer, **`Error(Contract, #11) ExceedsCaseCap`** (hover the stamp for the ledger and latency). If the RPC is down, the stamp says so and shows the result recorded at setup; it never fakes a success.
3. **Every other stamp links to real data:** scene 3 to the 101 clawback that *succeeded* on a plain issuer (`UNCAPUSD`, [`9d0f2e…b930`](https://stellar.expert/explorer/testnet/tx/9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930)), scene 5 to the one 100 recovery signed 2-of-2 ([`bdefb8…d4cf`](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf)), scene 6 to a live Horizon read of the locked issuer (`master_weight = 0`). Both transactions are re-checked live on Horizon when the scene opens.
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
| Recover the **100** duplicate | Executes | **Executes once**, Finance + Compliance cosign (`500 → 400`) · [tx `bdefb8…d4cf`](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) |
| **101** (1% typo) | **Executes** (`500 → 399`) · [tx `9d0f2e…b930`](https://stellar.expert/explorer/testnet/tx/9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930) | **Blocked** · `Error(Contract, #11) ExceedsCaseCap` |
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

The case expires at ledger `6956810` (about 35 days after setup). If testnet resets or the case expires, `pnpm demo:setup` deploys a fresh instance through Friendbot in about 90 s.

### Tests and local app

```bash
cargo test                              # 23 Soroban tests: the 5 invariants, positive and negative
pnpm test                               # 15 TypeScript tests for the verification core
pnpm --dir web install && pnpm web:dev  # the live app, locally
```

Node.js ≥ 22 and pnpm are enough for `pnpm verify`. Rust (`wasm32v1-none`) and `stellar-cli` 30.x are only needed for `cargo test` or to rebuild the `.wasm`.

## Testnet evidence (Protocol 30)

**Recorded refusal** opens a signed setup transaction. Scene 4 runs a fresh read-only simulation against the already used case. Your click creates no transaction. The first two recorded attempts happened before the recovery. The replay happened after it.

Horizon reports `successful: false` for all three failures. RPC `getTransaction` diagnostic topics showed `sceContract` code 11 (ExceedsCaseCap) on 2026-12-20 UTC. Explorers may show only the failure status. RPC diagnostics have limited retention.

| Artifact | Value |
|---|---|
| BONUSD issuer (locked) | [`GA5X5N…X6GY`](https://stellar.expert/explorer/testnet/account/GA5X5NT5BKE2D2BL66Z4E7IXDL2VIWGVOARCPSXS46T7HTXJLOMXX6GY) · `master_weight = 0`, 0 active signers |
| BONUSD SAC | [`CDMT5O…WFVH`](https://stellar.expert/explorer/testnet/contract/CDMT5OXPYS4LJ7TSUMIRPPNTCPL734WADE427IR6MHQ5NWAZ3UF5WFVH) · `admin = ClawCap` |
| ClawCap contract | [`CA5M4Q…HJCH`](https://stellar.expert/explorer/testnet/contract/CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH) |
| Kofi (holder) | [`GDLE3T…7CR2`](https://stellar.expert/explorer/testnet/account/GDLE3TTGSTIWSDKFHD4BWOIS6IQPYNEQAJV5YVWNWB7JKIOPI2GY7CR2) |
| Case `#42` opened (cap 100, expiry `6956810`) | [`dc0d5f…7dc3`](https://stellar.expert/explorer/testnet/tx/dc0d5f33cdbd4ebcb39e36ec714ae00fe7780f5c4f878626ed6d51c0cace7dc3) |
| 101 BONUSD · ledger 6356812 | Failed #11 · [Explorer](https://stellar.expert/explorer/testnet/tx/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) · [Horizon](https://horizon-testnet.stellar.org/transactions/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) |
| 500 BONUSD · ledger 6356813 | Failed #11 · [Explorer](https://stellar.expert/explorer/testnet/tx/6a58360eed037c380e8b816aed78789ab493b17131a49fc204646aaed5b47e78) · [Horizon](https://horizon-testnet.stellar.org/transactions/6a58360eed037c380e8b816aed78789ab493b17131a49fc204646aaed5b47e78) |
| 100 BONUSD, 2/2 | [`bdefb8…d4cf`](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) · ledger `6356814`, `500 → 400` |
| +1 replay · ledger 6356815 | Failed #11 · [Explorer](https://stellar.expert/explorer/testnet/tx/de3376844ef334f41539471522724a76a07ce42db5f12ca51494912323e2fc67) · [Horizon](https://horizon-testnet.stellar.org/transactions/de3376844ef334f41539471522724a76a07ce42db5f12ca51494912323e2fc67) |
| Classic `ClawbackOp` | Rejected before ledger inclusion · `tx_bad_auth` · no explorer record |
| Executor tries `open_case` | Failed on-chain · [`a35a2c…8f13`](https://stellar.expert/explorer/testnet/tx/a35a2c0810bdcbfbede07a634d73112466c7dddd85c83de58fe654d79d188f13) |
| Baseline: 101 UNCAPUSD, no ClawCap | **Succeeded** · [`9d0f2e…b930`](https://stellar.expert/explorer/testnet/tx/9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930) · ledger `6350579`, `500 → 399` |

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
