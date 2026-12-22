# ClawCap · Soroban contract and deployment records

## 1. Soroban Contract: `clawcap` (`contracts/clawcap`)

### Roles & Immutability
- `sac: Address` — Stellar Asset Contract address of the regulated asset (`PAYUSD`, `BONUSD` or `FRACUSD` in the testnet records).
- `opener: Address` — Opens bounded clawback cases. **Cannot** execute clawbacks.
- `executor_a: Address`, `executor_b: Address` — Must both authorize (`require_auth()`) every `execute_clawback`. **Cannot** open cases.
- Invariant at `init`: `opener != executor_a`, `opener != executor_b`, `executor_a != executor_b`.
- **No backdoors**: the contract exposes NO `upgrade`, NO `set_admin`, NO `mint`, and `init` can only succeed once.

### Types
```rust
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub sac: Address,
    pub opener: Address,
    pub executor_a: Address,
    pub executor_b: Address,
    pub max_case_cap: i128,
    pub max_window_cap: i128,
    pub window_ledgers: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Case {
    pub case_id: BytesN<32>,
    pub target: Address,
    pub cap: i128,
    pub used: i128,
    pub opened_ledger: u32,
    pub expiry_ledger: u32,
}
```

### Error Codes (`#[contracterror]`, `u32`)
| Code | Variant | Meaning |
|---:|---|---|
| 1 | `AlreadyInitialized` | `init` called more than once |
| 2 | `NotInitialized` | method called before `init` |
| 3 | `InvalidConfig` | duplicate role addresses, non-positive caps/window, or `max_case_cap > max_window_cap` |
| 4 | `InvalidAmount` | `cap <= 0` or `amount <= 0` |
| 5 | `InvalidExpiry` | `expiry_ledger <= current_ledger` |
| 6 | `CaseAlreadyExists` | `case_id` already exists (no reopening) |
| 7 | `CaseNotFound` | unknown `case_id` |
| 8 | `CaseExpired` | `current_ledger > case.expiry_ledger` |
| 9 | `ExceedsMaxCaseCap` | `cap > config.max_case_cap` |
| 10 | `ExceedsWindowCap` | sum of caps of cases opened for `target` within `window_ledgers` exceeds `config.max_window_cap` (does not cap executions of cases opened in earlier windows) |
| 11 | `ExceedsCaseCap` | `case.used + amount > case.cap` (covers `101 > 100` and `+1` replay) |

### Public Methods
1. `init(env: Env, sac: Address, opener: Address, executor_a: Address, executor_b: Address, max_case_cap: i128, max_window_cap: i128, window_ledgers: u32) -> Result<(), ClawCapError>`
   - Validates not initialized, distinct roles, `max_case_cap > 0`, `max_window_cap >= max_case_cap`, `window_ledgers > 0`.
   - Stores `Config` in instance storage.
2. `open_case(env: Env, case_id: BytesN<32>, target: Address, cap: i128, expiry_ledger: u32) -> Result<Case, ClawCapError>`
   - Requires `config.opener.require_auth()`.
   - Validates `cap > 0`, `cap <= config.max_case_cap`, `expiry_ledger > env.ledger().sequence()`, `case_id` unused.
   - Enforces rolling window cap per `target` on **case openings**: sum of `cap` of cases opened for `target` with `opened_ledger + window_ledgers > current_ledger` plus new `cap` must be `<= config.max_window_cap`. No upper bound is enforced on `expiry_ledger`.
   - Stores `Case` (persistent storage, `TTL_THRESHOLD = 17_280 * 7`, `TTL_EXTEND_TO = 17_280 * 30`) and emits event `("case_opened", case_id, target) -> (cap, expiry_ledger)`.
3. `execute_clawback(env: Env, case_id: BytesN<32>, amount: i128) -> Result<Case, ClawCapError>`
   - Requires `config.executor_a.require_auth()` AND `config.executor_b.require_auth()`.
   - Validates `amount > 0`, case exists, `env.ledger().sequence() <= case.expiry_ledger`, and `case.used.checked_add(amount) <= Some(case.cap)` (else `ExceedsCaseCap`). Does not check `max_window_cap`; cases opened in earlier windows remain executable until `expiry_ledger`.
   - Updates `case.used += amount` BEFORE calling SAC (checks-effects-interactions).
   - Calls `token::StellarAssetClient::new(&env, &config.sac).clawback(&case.target, &amount)`.
   - Emits event `("clawback_executed", case_id, case.target) -> (amount, case.used, case.cap)`.

### Operating notes
- **Storage lifetime.** Each write extends entries to about 30 days (`TTL_EXTEND_TO`). A case with a later `expiry_ledger` that nobody touches will be archived before it expires and must be restored (`restoreFootprint`) or extended. The testnet records were extended to about 100 days by separate transactions.
- **Window history.** `Window(target)` keeps one `(ledger, cap)` entry per case opened for that account in the current window. Only the opener can add entries, but many small cases make that list, and the cost of `open_case`, grow linearly.
4. `get_config(env: Env) -> Result<Config, ClawCapError>`
5. `get_case(env: Env, case_id: BytesN<32>) -> Result<Case, ClawCapError>`

### Build & Reproducible Wasm
- **Prerequisites:** `stellar-cli` 30+ (tested with `30.1.0`), Rust `1.99.1`, and target `wasm32v1-none` (`rustup target add wasm32v1-none`). `soroban-sdk` 30.1.0 requires `stellar contract build` rather than raw `cargo build --target wasm32v1-none --release`.
- **Reproducible build:** the Wasm built from this repo (`target/wasm32v1-none/release/clawcap.wasm`, 8,073 bytes) has SHA-256 `8a7515760b44d4a746e46c9c22f0da6bdbb9ff5e1f19d0a683c77d0330a2b19e`, identical to the three deployed contracts: `CDXBXS6QTVRWKK4HK3RL4ILYKQNGI4XE5EVXW5NJQCIPQ3L3VIL2LDK7` (PAYUSD), `CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH` (BONUSD) and `CCVRNQCHY6RFYEZEKP6FBBTWXIMMDZ3OEANB3VJDKSSAYHBPJQ7QMGQ7` (FRACUSD).
- **Verify:**
  ```bash
  stellar contract build
  shasum -a 256 target/wasm32v1-none/release/clawcap.wasm
  stellar contract fetch --id CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH --network testnet --out-file /tmp/deployed-clawcap.wasm
  shasum -a 256 /tmp/deployed-clawcap.wasm
  ```

## 2. Deployment & Proof Artifacts (`deployments/`)

All files are public testnet records with no secrets. `pnpm verify` reads all of them except `multisig-comparison.json`, which `pnpm verify:multisig` checks.

| File | What it records | Written by |
|---|---|---|
| `payment-case.json` | The duplicate-payment case shown in the comic (`PAYUSD`): payments, case opened from the duplicate payment, refused 500, recovery of 100, refused second 100, refused second ticket (`#6`). | `pnpm demo:payment-case` |
| `fractional-correction.json` | A cap of 100 used as 60, then a second 60 refused (`FRACUSD`). | `pnpm demo:fractional` |
| `repeated-correction.json` | The same 100 withdrawn twice from a 2-of-2 multisig issuer, with no ClawCap. | `pnpm compare:multisig` |
| `multisig-comparison.json` | A 2-of-2 multisig issuer: one signature refused, two signatures take 101. | `pnpm compare:multisig` |
| `testnet.json`, `testnet-proof.json` | The first deployment (`BONUSD`, case #42), described below. | `pnpm demo:setup` |

### `deployments/testnet.json` (public, no secrets)
```json
{
  "network": "testnet",
  "horizonUrl": "https://horizon-testnet.stellar.org",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "assetCode": "BONUSD",
  "issuerPublicKey": "G...",
  "sacContractId": "C...",
  "clawcapContractId": "C...",
  "openerPublicKey": "G...",
  "executorAPublicKey": "G...",
  "executorBPublicKey": "G...",
  "holderPublicKey": "G...",
  "maxCaseCap": "1000000000",
  "maxWindowCap": "2000000000",
  "windowLedgers": 17280,
  "deployedAt": "2026-12-20T..."
}
```
*(Amounts in stroops: 1 BONUSD = 10_000_000 stroops; 100 BONUSD = 1_000_000_000 stroops; 500 BONUSD = 5_000_000_000 stroops.)*

### `deployments/testnet-proof.json` (public testnet records)
```json
{
  "caseIdHex": "...",
  "caseCap": "1000000000",
  "holderBalanceBefore": "5000000000",
  "holderBalanceAfter": "4000000000",
  "issuerMasterWeight": 0,
  "issuerSignersCount": 0,
  "sacAdminContractId": "C...",
  "openCaseTxHash": "...",
  "reject101Error": "Error(Contract, #11)",
  "accept100TxHash": "...",
  "accept100Ledger": 0,
  "rejectReplay1Error": "Error(Contract, #11)",
  "rejectClassicBypassError": "tx_bad_auth",
  "rejectExecutorOpenCaseError": "HostError",
  "baselineAssetCode": "UNCAPUSD",
  "baselineIssuerPublicKey": "G...",
  "baselineAccept101TxHash": "...",
  "baselineBalanceBefore": "5000000000",
  "baselineBalanceAfter": "3990000000"
}
```
