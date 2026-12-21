# ClawCap · The correction happened twice

Kofi earned 400 delivering orders. Payroll sent him an extra 100 by mistake. Two people approved the correction. Then they approved it again.

**Should a second approval cost Kofi a quarter of his pay?** ClawCap lets Stellar issuers set a cumulative recovery limit **per case**.

**[Play Kofi’s 60-second story →](https://noegng.github.io/clawcap/)** · No wallet required

In the last panel, open **Try 60 + 60**. Replay two recorded requests on a separate testnet case and inspect each receipt.

---

## Who it’s for

Regulated asset issuers and payroll platforms on Stellar that already enable clawback (`AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED`) and want holders to verify that recoveries stay capped per case even if signers approve a duplicate or oversized withdrawal. **No user interviews or production pilots have been conducted yet**—Kofi and Swiftlane are illustrative names based on Stellar’s documented regulated-asset clawback flow ([SDF’s Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work)).

## Why not multisig or OpenZeppelin?

A payroll platform that issues its own Stellar asset can require two people to sign each withdrawal. Both can still approve the same correction twice.

| Starting balance 500 | First correction | Second request | Balance |
|---|---|---|---|
| Two signatures on each transaction | [100 removed](https://stellar.expert/explorer/testnet/tx/45a984563a4c25e6722bb5bdc6149b0955c508ddc7ff0ee5fdfe23813cbbd997) | [Another 100 removed](https://stellar.expert/explorer/testnet/tx/60f7467b853317736de03b9dfc46aa7b511802871d80d8f83d9efcf227ec8f70) | **300** |
| ClawCap · case #42, cap 100 | [100 removed](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) | 100 refused in simulation | **400** |

Choose **Take 100 again**. The comic simulates a fresh request on the exhausted case. The two withdrawals above are distinct signed transactions on a separate testnet asset. No wallet action is required.

[OpenZeppelin Contracts for Stellar](https://docs.openzeppelin.com/stellar-contracts) provides [SAC Admin Generic](https://docs.openzeppelin.com/stellar-contracts/tokens/fungible/sac-admin-generic) and [SAC Admin Wrapper](https://docs.openzeppelin.com/stellar-contracts/tokens/fungible/sac-admin-wrapper) scaffolding for custom SAC authorization, plus a smart-account [`spending_limit` policy](https://docs.openzeppelin.com/stellar-contracts/accounts/policies) that tracks cumulative `transfer` calls over a rolling window (and rejects other call types under that rule). It does not ship an out-of-the-box per-case cumulative clawback cap with role separation (`opener` vs 2-of-2 `executors`), zero upgrade/admin/mint backdoors, and a permanently locked Classic issuer (`master_weight = 0`).

## Limits

- **Duplicate case for the same payout:** `case_id` is opaque on-chain, so opening a second case for the same payment remains possible if `opener` and both executors bypass client checks. [`examples/payment-reference`](examples/payment-reference/) shows client-side deterministic deduplication by `(network, txHash, operationIndex)`.
- **Rolling window caps case openings, not daily executions:** `max_window_cap` (`200 BONUSD`) bounds the sum of caps of cases **opened** for one account over `17,280` ledgers (~1 day). Because `open_case` enforces no maximum `expiry_ledger`, cases opened in earlier windows remain executable until their `expiry_ledger`.
- **Clawback burns tokens, no mint:** `sac.clawback()` destroys tokens in place rather than transferring them, and this minimal contract intentionally omits `mint`, `freeze`, `set_admin`, and `upgrade`.
- **Already-spent funds:** Clawback can only burn tokens still in the holder’s account; any shortfall requires an off-chain repayment flow.
- **Separate deploy and `init`:** `init` is called after deployment rather than in a Soroban `__constructor`. Deployers must verify `get_config()` matches the expected roles and bounds before calling `sac.set_admin(clawcap)` and locking the Classic issuer key.

## How it works

1. **Support** checks the payroll records and opens a case for an account, amount and expiry. The contract knows the case ID. Our [optional client example](examples/payment-reference/) flags two tickets for the same payment before signing. The deployed contract does not check payment references.
2. **Finance and Compliance** authorize each recovery. Neither can open a case.
3. **ClawCap** adds the request to prior recoveries. It burns the approved amount from the current balance only if the total stays within the cap. Even two requests of 60 would exceed a cap of 100.

```mermaid
flowchart LR
  A[Support opens case] --> B[Finance and Compliance sign]
  B --> C{Within remaining cap?}
  C -->|Yes| D[Burn approved amount]
  C -->|No| E[Keep balance unchanged]
```

### Why the issuer cannot bypass the cap

The [setup script](scripts/setup-and-demo.ts) makes ClawCap the administrator of the Stellar Asset Contract, then disables the original issuer’s master key and leaves no active signers. The [Soroban contract](contracts/clawcap/src/lib.rs) has no upgrade, mint or admin replacement function. Its `require_auth()` checks enforce the three separate roles.

The deployed policy also limits the sum of caps of cases **opened** for one account to 200 BONUSD in any rolling window of 17,280 ledgers (~1 day). Opening a case consumes that opening allowance immediately even if the officers never execute it; cases opened in earlier windows remain executable until their `expiry_ledger` (no maximum expiry is enforced on-chain). See the [contract interface and error codes](CONTRACTS.md).

## Verify on Stellar

The [repeated correction receipts](deployments/repeated-correction.json) identify the comparison issuer and both transactions. The verifier checks the signatures, amounts, recipient account and remaining balance. The comparison below uses separate issuers for the single-request boundary cases.

<details>
<summary>Transaction history, issuer lock and individual amount checks</summary>


**All seven transactions below were signed and recorded on Stellar testnet**, including the failed attempts. The first row uses a separate token to show what happens without ClawCap. The remaining rows use BONUSD.

| Action | Result | Stellar Expert |
|---|---|---|
| Plain issuer removes 101 UNCAPUSD | Succeeded · 500 → 399 | [`9d0f2efa…a4b930`](https://stellar.expert/explorer/testnet/tx/9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930) |
| Support opens a case for 100 BONUSD | Case opened | [`dc0d5f33…ce7dc3`](https://stellar.expert/explorer/testnet/tx/dc0d5f33cdbd4ebcb39e36ec714ae00fe7780f5c4f878626ed6d51c0cace7dc3) |
| Officers request 101 | Rejected · 500 remains | [`d104ea21…f9384e`](https://stellar.expert/explorer/testnet/tx/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) |
| Officers request all 500 | Rejected · 500 remains | [`6a58360e…b47e78`](https://stellar.expert/explorer/testnet/tx/6a58360eed037c380e8b816aed78789ab493b17131a49fc204646aaed5b47e78) |
| Both officers approve 100 | Succeeded · 500 → 400 | [`bdefb893…1ad4cf`](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) |
| Officers request one more unit | Rejected · 400 remains | [`de337684…e2fc67`](https://stellar.expert/explorer/testnet/tx/de3376844ef334f41539471522724a76a07ce42db5f12ca51494912323e2fc67) |
| An executor tries to open another case | Rejected · wrong role | [`a35a2c08…188f13`](https://stellar.expert/explorer/testnet/tx/a35a2c0810bdcbfbede07a634d73112466c7dddd85c83de58fe654d79d188f13) |

**Check the extra unit.** The [successful recovery](https://horizon-testnet.stellar.org/transactions/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) appears at ledger 6356814. The [next attempt](https://horizon-testnet.stellar.org/transactions/de3376844ef334f41539471522724a76a07ce42db5f12ca51494912323e2fc67) shows `successful: false` at ledger 6356815. On 20 December 2026 UTC, RPC diagnostics confirmed `Error(Contract, #11)` (`ExceedsCaseCap`) for all three over-limit requests.

**What happens when you click?** The [comic](web/src/stellar.ts) runs a read-only simulation against the case after the recovery. Your click creates no transaction. “Recorded refusal” opens the corresponding signed example. The 101 and 500 attempts were recorded before the recovery, and the extra unit after it.

**Why is there no transaction for the Classic bypass?** The network rejected the locked issuer’s direct clawback with `tx_bad_auth` before ledger inclusion. Check the [issuer account](https://horizon-testnet.stellar.org/accounts/GA5X5NT5BKE2D2BL66Z4E7IXDL2VIWGVOARCPSXS46T7HTXJLOMXX6GY) for the zero master weight and absence of active signers.

[Contract on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH) · [Deployment details](deployments/testnet.json) · [Transaction hashes and balances](deployments/testnet-proof.json)

## Plain 2-of-2 multisig vs ClawCap

We also tested a single request of 101 on a disposable testnet asset, `MSIGUSD`, whose issuer has its master key disabled and two signers of weight 1 with every threshold at 2.

| Same request: take 101 on a 100 mistake | Result | Evidence |
|---|---|---|
| Plain 2-of-2, one signature | Refused `tx_bad_auth` · 500 remains | Never reaches a ledger; the issuer’s [thresholds and signers](https://horizon-testnet.stellar.org/accounts/GDAVSHFK2E5PAYPVSOCJZFJBMUFIFTF74ZE4RCEKMSOKA24DVAXW3SNS) show why |
| Plain 2-of-2, both signatures | **Succeeded · 500 → 399** | [`9597b1c0…29c2d7`](https://stellar.expert/explorer/testnet/tx/9597b1c02507a8d5bba0e596ebcb8f19a133cde6e390fc35e696c7eebf29c2d7) |
| ClawCap, both officers, case capped at 100 | Refused `Error(Contract, #11)` · 500 remains | [`d104ea21…f9384e`](https://stellar.expert/explorer/testnet/tx/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) |

Check it without keys: `pnpm verify:multisig` reads [the recorded comparison](deployments/multisig-comparison.json) and confirms the 2-of-2 configuration, the 101 clawback and its two signatures, the live 399 balance and the failed ClawCap transaction on Horizon. To record a fresh comparison on new disposable testnet accounts, run `pnpm compare:multisig`. Its Horizon URL and network passphrase are fixed to testnet; it keeps the generated keys in memory and never prints or writes them.

**Reading the comparison.** The single-signature refusal happens before ledger inclusion, so it has no transaction hash; the on-chain thresholds are the durable proof. ClawCap’s 101 refusal was recorded on its own `BONUSD` asset (pre-recovery), not on `MSIGUSD` or `UNCAPUSD`. The live simulations use the case after the first recovery.

## Cumulative cap (60 accepted, second 60 refused)

To verify that ClawCap enforces a cumulative limit across partial recoveries—not only a single-request ceiling—we recorded a separate disposable testnet witness on `FRACUSD` ([contract `CDRL2U…MBNN`](https://stellar.expert/explorer/testnet/contract/CDRL2UMBI7FAKWFZW5U2IXKKD72JBARDHN3UWMBC4Z3SK7YCS4R7MBNN), distinct from the main `BONUSD` deployment). On a case capped at 100, a first recovery of 60 succeeded (`500 → 440`, [`3870cb0d…91880a`](https://stellar.expert/explorer/testnet/tx/3870cb0d679201406e4802bd6628f74373bf6b99fe3976dddd604e3e4a91880a)) and a second 60 was rejected with `Error(Contract, #11)` while keeping the balance at 440 ([`e5777044…7bdeb0`](https://stellar.expert/explorer/testnet/tx/e57770445f3156aa776e4df2614689a0c1481134c2862969f72a983bbb7bdeb0)). Verify without keys via `pnpm verify:fractional` (or record a fresh disposable run with `pnpm demo:fractional`).

</details>

## How to run

With Node.js 22.12+ and pnpm, verify the two withdrawals and the capped recovery without a wallet, secrets or environment variables.

```bash
git clone https://github.com/noegng/clawcap.git
cd clawcap
pnpm install --frozen-lockfile
pnpm verify
```

The [verifier](scripts/verify-demo.ts) checks the public files for secrets, reads the issuer lock and asset administrator, confirms Kofi’s recovery and balance, simulates another 100 and boundary amounts, re-checks the 60 + 60 cumulative witness, and compares the plain issuer’s result.

| Task | Command |
|---|---|
| Start the comic locally | `pnpm --dir web install --frozen-lockfile && pnpm web:dev` |
| Check the plain multisig comparison | `pnpm verify:multisig` |
| Check the cumulative 60 + 60 cap witness | `pnpm verify:fractional` |
| Build the Soroban Wasm | `stellar contract build` |
| Run TypeScript tests | `pnpm test` |
| Run contract tests | `cargo test` |

Rebuilding the Wasm requires `stellar-cli` 30+ (tested with `30.1.0`), Rust stable, and the `wasm32v1-none` target (`rustup target add wasm32v1-none`).

**Reproducible build:** the Wasm built from this repo has SHA-256 `8a7515760b44d4a746e46c9c22f0da6bdbb9ff5e1f19d0a683c77d0330a2b19e`, identical to the deployed contract (`CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH`). Verify locally:

```bash
stellar contract build
shasum -a 256 target/wasm32v1-none/release/clawcap.wasm
stellar contract fetch --id CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH --network testnet --out-file /tmp/deployed-clawcap.wasm
shasum -a 256 /tmp/deployed-clawcap.wasm
```

The case expires at ledger 6956810. Testnet resets can invalidate these records and RPC diagnostics expire. To create a fresh testnet deployment, build the release Wasm with `stellar contract build` and run `pnpm demo:setup`. This replaces the local deployment files.

## Next steps

- **Test a real payroll correction.** Ask a payroll team how it verifies a duplicate before opening a case. ClawCap enforces the approved amount. If all three roles cooperate, they can open additional cases within the rolling cap.
- **Handle money already spent.** Add a repayment request for any shortfall. A clawback burns tokens still in the account and sends no funds to a third party.
- **Separate issuer permissions.** Define independent policies for minting, freezing and exceptional orders. The demo uses fixed supplies of test tokens.

[SDF’s Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work) describes U.S. Bank testing freeze and clawback on Stellar.

## License

[MIT](LICENSE)
