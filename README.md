# ClawCap · Take back the 100 paid by mistake, not the pay Kofi earned

Kofi rode four hours in the rain and earned 400 in delivery pay. A payroll retry bug paid his last 100 a second time **by mistake**, so his wallet shows 500.

The platform has to take back that extra 100 without touching the wages he worked for. On Stellar, native clawback has no amount limit—and even a 2-of-2 multisig signs 101 as readily as 100. ClawCap opens one capped case per mistake. The guarantee is **per case**: this case can recover 100 and not one unit more.

**[Play Kofi’s 60-second story →](https://noegng.github.io/clawcap/)** · **[Open live `#proof` verifier →](https://noegng.github.io/clawcap/#proof)** · No wallet required

---

## How it works

On Stellar, an issuer can use a **clawback** to remove tokens from a holder’s balance. A multisignature account decides who must approve that action. Even if everyone signs, a typo can still turn a correction of 100 into a withdrawal of 101.

ClawCap gives the issuer a way to enforce a limit on each correction.

1. **Support opens a case** for Kofi’s account with a cap of 100 and an expiry ledger. Support cannot execute the recovery.
2. **Finance and Compliance both sign.** Neither officer can open a case. The contract checks their authorizations and adds the requested amount to the total already recovered.
3. **The contract enforces the cap.** A request for 101 fails. A request for 100 succeeds and burns the duplicate tokens. Running the script again for even one more unit fails because the case has no allowance left.

```mermaid
flowchart LR
  A[Support opens case] --> B[Finance and Compliance sign]
  B --> C{Within remaining cap?}
  C -->|Yes| D[Burn approved amount]
  C -->|No| E[Keep balance unchanged]
```

### Why the issuer cannot bypass the cap

The [setup script](scripts/setup-and-demo.ts) makes ClawCap the administrator of the Stellar Asset Contract, then disables the original issuer’s master key and leaves no active signers. The [Soroban contract](contracts/clawcap/src/lib.rs) has no upgrade, mint or admin replacement function. Its `require_auth()` checks enforce the three separate roles.

The deployed policy also limits the sum of case caps opened for one account to 200 BONUSD in any rolling window of 17,280 ledgers. Opening a case consumes that allowance even if the officers never execute it. See the [contract interface and error codes](CONTRACTS.md).

## Testnet evidence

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

Does a multisig not already protect Kofi? It controls **who** signs, not **how much**. We reproduced it on a disposable testnet asset, `MSIGUSD`, whose issuer has its master key disabled and two signers of weight 1 with every threshold at 2.

| Same request: take 101 on a 100 mistake | Result | Evidence |
|---|---|---|
| Plain 2-of-2, one signature | Refused `tx_bad_auth` · 500 remains | Never reaches a ledger; the issuer’s [thresholds and signers](https://horizon-testnet.stellar.org/accounts/GDAVSHFK2E5PAYPVSOCJZFJBMUFIFTF74ZE4RCEKMSOKA24DVAXW3SNS) show why |
| Plain 2-of-2, both signatures | **Succeeded · 500 → 399** | [`9597b1c0…29c2d7`](https://stellar.expert/explorer/testnet/tx/9597b1c02507a8d5bba0e596ebcb8f19a133cde6e390fc35e696c7eebf29c2d7) |
| ClawCap, both officers, case capped at 100 | Refused `Error(Contract, #11)` · 500 remains | [`d104ea21…f9384e`](https://stellar.expert/explorer/testnet/tx/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) |

Check it without keys: `pnpm verify:multisig` reads [the recorded comparison](deployments/multisig-comparison.json) and confirms the 2-of-2 configuration, the 101 clawback and its two signatures, the live 399 balance and the failed ClawCap transaction on Horizon. To record a fresh comparison on new disposable testnet accounts, run `pnpm compare:multisig`. Its Horizon URL and network passphrase are fixed to testnet; it keeps the generated keys in memory and never prints or writes them.

**Reading the comparison.** The single-signature refusal happens before ledger inclusion, so it has no transaction hash; the on-chain thresholds are the durable proof. ClawCap’s 101 refusal was recorded on its own `BONUSD` asset (pre-recovery), not on `MSIGUSD` or `UNCAPUSD`. Both the [60-second comic](https://noegng.github.io/clawcap/) and the [browser `#proof` view](https://noegng.github.io/clawcap/#proof) display and live-check this `MSIGUSD` 2-of-2 comparison alongside the read-only `BONUSD` RPC simulations, keeping assets, recorded states, and simulations distinct.

## How to run

With Node.js 22.12+ and pnpm, run the seven verification checks without a wallet, secrets or environment variables.

```bash
git clone https://github.com/noegng/clawcap.git
cd clawcap
pnpm install --frozen-lockfile
pnpm verify
```

The [verifier](scripts/verify-demo.ts) checks the public files for secrets, reads the issuer lock and asset administrator, confirms Kofi’s recovery and balance, simulates the 101 and +1 attempts, and compares the plain issuer’s result.

| Task | Command |
|---|---|
| Start the comic locally | `pnpm --dir web install && pnpm web:dev` |
| Check the plain multisig comparison | `pnpm verify:multisig` |
| Run TypeScript tests | `pnpm test` |
| Run contract tests | `cargo test` |

The case expires at ledger 6956810. Testnet resets can invalidate these records and RPC diagnostics expire. To create a fresh testnet deployment, build the release Wasm with `cargo build --target wasm32v1-none --release` and run `pnpm demo:setup`. This replaces the local deployment files.

## Next steps

- **Test a real payroll correction.** Ask a payroll team how it verifies a duplicate before opening a case. ClawCap enforces the approved amount. If all three roles cooperate, they can open additional cases within the rolling cap.
- **Handle money already spent.** Add a repayment request for any shortfall. A clawback burns tokens still in the account and sends no funds to a third party.
- **Separate issuer permissions.** Define independent policies for minting, freezing and exceptional orders. The demo uses fixed supplies of test tokens.

[SDF’s Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work) describes U.S. Bank testing freeze and clawback on Stellar.

## License

[MIT](LICENSE)
