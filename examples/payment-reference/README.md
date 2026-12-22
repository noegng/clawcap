# Off-chain payment-reference deduplication (isolated example)

**Duplicate payroll transfers.** Use `registerDuplicate` for intake and `signDuplicate` before signing. Both require the original transfer and the suspected repeat. Only the later matching operation can identify the case. See [payroll.ts](payroll.ts). The single-operation API below is for generic payment references and cannot establish which transfer was a repeat.

**Question:** What happens if two different recovery dossiers are opened for the **same** Stellar payment (with different dossier IDs), when the deployed `ClawCap` contract treats `case_id: BytesN<32>` as an opaque identifier?

**Observed result:** Without modifying or redeploying `ClawCap`, an integrator can derive `case_id` deterministically from the canonical payment reference `(network, txHash, operationIndex)`, verify the payment operation against public Horizon data (or an explicit fixture), block duplicate reports even when internal dossier IDs differ, and distinguish distinct valid payment operations (including two operations inside the same transaction). If an operator bypasses the client, verifying executors can still refuse to sign an arbitrary `case_id`, **but** the unmodified on-chain contract cannot stop an `opener` from consuming `max_window_cap` or prevent double recovery if `opener` and both `executors` bypass verification together.

---

## 1. Canonical identifier and deterministic `case_id`

Each Stellar payment operation is identified canonically by:

```text
networkIdHex  = sha256(networkPassphrase)
canonicalKey  = "clawcap:payment-ref:v1:" + networkIdHex + ":" + lowercase(txHash) + ":" + operationIndex
caseIdHex     = sha256("clawcap:case-id:v1:" + canonicalKey)   // 32 bytes -> BytesN<32> for ClawCap.open_case
```

Why this representation:
- **Unambiguous:** `networkIdHex` (64 hex), `txHash` (64 hex), and `operationIndex` (0-based non-negative integer) have fixed domains, preventing delimiter collisions.
- **Cross-network safe:** Testnet and mainnet transactions cannot collide even if a hash were ever reused.
- **Multi-operation safe:** Two valid `payment` operations in the same batch transaction (`operationIndex = 0` and `operationIndex = 1`) produce distinct `canonicalKey` and `caseIdHex` values.
- **Compatible with unmodified `ClawCap`:** `caseIdHex` is a 32-byte value (`BytesN<32>`) usable directly as `open_case(case_id, ...)`.

## 2. Pre-opening payment verification

Before accepting a dossier or deriving a `case_id`, `verifyPaymentOperation` checks the transaction and its operations (from an explicit offline fixture or read-only Horizon `GET /transactions/{hash}` + `/operations`):
1. The transaction succeeded on-chain (`tx.successful === true`).
2. `operationIndex` exists in the transaction and `op.transaction_successful === true`.
3. If a Horizon operation ID (`expectedOperationId`) is provided, it matches `op.id`, and any numeric Horizon TOID matches `(BigInt(op.id) & 0xfffn) === BigInt(operationIndex + 1)`.
4. The operation type is `payment` (rejects `change_trust`, `clawback`, `create_account`, `invoke_host_function`).
5. `asset_code` and `asset_issuer` match the expected regulated asset (e.g. `BONUSD` issued by `GA5X5N...`).
6. `to` matches the recovery `target` holder account.
7. `requestedCapStroops > 0` and `requestedCapStroops <= paymentAmountStroops`.

### Public data vs explicit fixtures

- **Public testnet snapshot (and live `--live` target):** Real `BONUSD` payment to Kofi on Stellar testnet — transaction [`996a1edc...976e21`](https://horizon-testnet.stellar.org/transactions/996a1edc41b30a0d8707e6d1f54444a85f14bf9caf3acd4f5bf94a4786976e21), ledger `6356804`, Horizon operation ID `27302265287098369` (`operationIndex: 0`, `500.0000000 BONUSD`). Negative public snapshots use the real testnet `UNCAPUSD` payment (`2789cbde...97703`) and `UNCAPUSD` clawback (`9d0f2efa...4b930`).
- **Explicit synthetic fixtures (`fixtures.ts`):** Because the live testnet `BONUSD` deployment only executed a single funding payment, multi-operation batch cases (`BATCH_TX_HASH` with `op 0 = 400 BONUSD`, `op 1 = 100 BONUSD`, `op 2 = change_trust`), a second valid payment transaction (`SECOND_PAYMENT_TX_HASH`), and a failed transaction (`FAILED_TX_HASH`) are provided as explicit synthetic fixtures clearly separated from public testnet snapshots.

## 3. Guarantee boundary when an operator bypasses the client

This example is strictly **off-chain**. The deployed `ClawCap` contract (`contracts/clawcap/src/lib.rs`) is unchanged and does not parse Stellar payment history on-chain.

| Threat / scenario | What an integrator CAN guarantee | What an integrator CANNOT guarantee (unmodified contract) |
|---|---|---|
| Two support tickets (`TICKET-A`, `TICKET-B`) report the same payment through the client | Blocked locally (`duplicate_payment`) regardless of ticket ID or `txHash` casing; both map to the same `canonicalKey` and `caseIdHex`. | — |
| Two uncoordinated compliant clients (no shared DB) report the same payment | Both derive the exact same `BytesN<32>` `case_id`; the unmodified `ClawCap` contract rejects the second `open_case` with `CaseAlreadyExists` (`#6`). | — |
| Two genuinely distinct payments (two ops in one tx, or two txs) | Both are accepted with distinct `canonicalKey` and `caseIdHex` values. | Proving business intent (e.g., whether an on-chain payment was truly an error vs legitimate pay) remains a payroll audit task. |
| Malicious or buggy `opener` bypasses the client and calls `ClawCap.open_case(arbitrary_case_id, ...)` directly | If `executor_a` and `executor_b` read the live case with `get_case` and pass it to `verifyBeforeExecutorSign` before signing, they reject a `case_id` that does not match the payment (`CASE_ID_MISMATCH`), a case opened against another account (`TARGET_MISMATCH`) and a cap above the agreed correction (`CAP_TOO_HIGH`). The bypassed `opener` cannot execute a clawback alone. | Cannot stop the bypassed `opener` from creating the rogue case on-chain, nor from consuming the target's rolling `max_window_cap` allowance (200 BONUSD per 17,280 ledgers). |
| `opener` AND both `executor_a` and `executor_b` bypass the client / sign blindly without checking the payment preimage | — | Cannot prevent two recoveries for the same payment under two arbitrary `case_id`s. Only the unmodified on-chain invariants still hold: `max_case_cap` (100 BONUSD), `max_window_cap` (200 BONUSD / 17,280 ledgers), role separation, 2-of-2 executor quorum, and the locked Classic issuer (`master_weight = 0`). |

Enforcing payment-reference uniqueness **at the smart-contract layer** without trusting executor-side verification would require a different architecture (e.g. routing payments through a Soroban contract that records payment receipts on-chain, or verifying signed attestations on-chain) and is explicitly outside the scope of the frozen `ClawCap` contract.

## 4. How to reproduce

From `repo/` (no new dependencies, no secrets, no transactions):

```bash
# 1. Run isolated unit tests (offline fixtures + mocked Horizon GET)
pnpm exec vitest run examples/payment-reference/

# 2. Typecheck this example in isolation
pnpm exec tsc -p examples/payment-reference/tsconfig.json --noEmit

# 3. Run the offline demonstration (explicit fixtures)
pnpm exec tsx examples/payment-reference/demo.ts

# 4. Run the live read-only check against public Stellar testnet Horizon (GET only)
pnpm exec tsx examples/payment-reference/demo.ts --live
```
