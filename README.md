# ClawCap · When payroll corrects the same mistake twice

Kofi earned 400 delivering orders. Payroll sent him 100 extra by mistake. Two people approved taking the extra 100 back. Then they approved it again.

**ClawCap sets a recovery limit per case, even when both signers approve a second withdrawal.**

**[Play Kofi’s story →](https://noegng.github.io/clawcap/)** · **[Watch the demo (2:23)](https://youtu.be/gQ9sDRUd6-k)** · No wallet required

![Stellar blocks a second correction in the live simulation. Kofi still has 400.](docs/comic-your-turn.png)

---

## What happens to Kofi’s pay?

| Starting balance 500 | First correction | Second request | Balance |
|---|---|---|---|
| Two signatures on each transaction | [100 removed](https://stellar.expert/explorer/testnet/tx/45a984563a4c25e6722bb5bdc6149b0955c508ddc7ff0ee5fdfe23813cbbd997) | [Another 100 removed](https://stellar.expert/explorer/testnet/tx/60f7467b853317736de03b9dfc46aa7b511802871d80d8f83d9efcf227ec8f70) | **300** |
| ClawCap · one case, cap 100 | [100 removed](https://stellar.expert/explorer/testnet/tx/4aabbe5a87250efef66293d6553760948eb9ae10dfc1e4a7d4ddbc31ba4e4e4c) | [Signed again, refused](https://stellar.expert/explorer/testnet/tx/ae089fc98acdf8de1538cb37e3fe36e9438596cf5ddbb4597bd62df1cfb79cbd) | **400** |

Every result above is a signed testnet transaction. The first row uses a separate comparison token.

The ClawCap row starts from a real duplicate: [100 paid](https://stellar.expert/explorer/testnet/tx/783386f2a8ed5fc66d19ff528345b8dbdc5f95d60d2ba6dc615920c0c8c479a3), then [the same 100 paid again](https://stellar.expert/explorer/testnet/tx/9b9a509d2bbe4e50dfabd3dac5e945de37209788a9fae5d498dd7ba4689e1f18). When a second team reported that same payment, [the contract refused to open another case](https://stellar.expert/explorer/testnet/tx/5c480a0da2325a952f45b34fac1fd200f42acaff508ea925ed0829c1c152aa37), because the case ID is derived from the payment.

In the comic, **Take 100 again** asks the live contract the same question without signing anything.

## Who it’s for

ClawCap is a reference recovery module for issuers of clawback-enabled tokens on Stellar, for the case where two signatures alone cannot prevent a repeated correction. It is not a full payroll token: once setup is finished, this prototype has no mint, freeze or cancel function, so supply is fixed. A production version would add minting with its own limit.

The issuer must control the asset and enable clawback before holders open their trustlines, because older trustlines are not covered. Circle’s USDC on Stellar has clawback turned off, so ClawCap cannot apply to it.

A contract that administers a Stellar asset is an established pattern. [OpenZeppelin’s example](https://github.com/OpenZeppelin/stellar-contracts/blob/main/examples/sac-admin-generic/src/contract.rs) already limits how much each operator can mint, but its clawback branch checks only who is calling, not the amount. Its [spending policies](https://docs.openzeppelin.com/stellar-contracts/accounts/policies) limit what an account spends. ClawCap adds the missing record: how much has already been recovered for one particular mistake.

## How it works

1. **Support** checks the payroll records and opens a case for an account, amount and expiry. Our [client example](examples/payment-reference/) checks both transfers and derives the case ID from the later payment, so two tickets for one payment get the same ID and the contract refuses the second. The contract itself does not read payments: it cannot recognise a case opened under an unrelated ID.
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

The [setup script](scripts/setup-and-demo.ts) makes ClawCap the administrator of the Stellar Asset Contract, then disables the original issuer’s master key and leaves no active signers. The [Soroban contract](contracts/clawcap/src/lib.rs) has no upgrade, mint, freeze or admin replacement function. Its `require_auth()` checks enforce the three separate roles.

One case has one cap. Support can also open cases worth up to 200 units in total for one account in any window of 17,280 ledgers (about a day). That window limits case openings, not withdrawals: a case opened earlier stays executable until its `expiry_ledger`, and the contract sets no maximum expiry. See the [contract interface and error codes](CONTRACTS.md).

## How to run

With Node.js 22.12+ and pnpm, check every receipt above without a wallet, secrets or environment variables.

```bash
git clone https://github.com/noegng/clawcap.git
cd clawcap
pnpm install --frozen-lockfile
pnpm verify
```

The [verifier](scripts/verify-demo.ts) decodes each receipt (contract, function, arguments, sender, second officer’s signature, balance change) and compares the deployed Wasm, roles and limits with this repository. For a refused receipt, the ledger shows that the contract stopped the call but not its error code. The verifier therefore asks the live contracts for the refused amounts again and checks the code.

| Task | Command |
|---|---|
| Start the comic locally | `pnpm --dir web install --frozen-lockfile && pnpm web:dev` |
| Check the plain multisig comparison | `pnpm verify:multisig` |
| Record a new duplicate-payment run | `pnpm demo:payment-case` |
| Build the Soroban Wasm | `stellar contract build` |
| Run TypeScript tests | `pnpm test` |
| Run contract tests | `cargo test` |

Rebuilding the Wasm requires `stellar-cli` 30+ (tested with `30.1.0`), Rust `1.99.1` (another compiler version can produce a different hash), and the `wasm32v1-none` target (`rustup target add wasm32v1-none`).

**Reproducible build:** the Wasm built from this repo has SHA-256 `8a7515760b44d4a746e46c9c22f0da6bdbb9ff5e1f19d0a683c77d0330a2b19e`, identical to the three deployed ClawCap contracts, including the duplicate-payment one (`CDXBXS6QTVRWKK4HK3RL4ILYKQNGI4XE5EVXW5NJQCIPQ3L3VIL2LDK7`). CI rebuilds it with Rust 1.99.1 and Stellar CLI 30.1.0 and fails if the hash differs. Verify locally:

```bash
stellar contract build
shasum -a 256 target/wasm32v1-none/release/clawcap.wasm
stellar contract fetch --id CDXBXS6QTVRWKK4HK3RL4ILYKQNGI4XE5EVXW5NJQCIPQ3L3VIL2LDK7 --network testnet --out-file /tmp/deployed-clawcap.wasm
shasum -a 256 /tmp/deployed-clawcap.wasm
```

The duplicate-payment case expires at ledger 8105552, about 100 days after it was recorded. The earlier BONUSD case expires at ledger 6956810, around 24 January 2027; from then on, `pnpm verify` expects the expiry refusal there. Testnet resets can invalidate these records and RPC diagnostics expire. To create a fresh deployment, build the release Wasm with `stellar contract build` and run `pnpm demo:setup` (the BONUSD records) and `pnpm demo:payment-case` (the duplicate-payment case shown in the comic). Each replaces its own deployment file.

### Connect a payroll app

Run the [payroll example](examples/payment-reference/payroll.ts) after installation.

```sh
pnpm exec tsx examples/payment-reference/payroll.ts
```

For duplicate payroll, use `registerDuplicate` and `signDuplicate` with both references. They compare sender, recipient, asset, amount and network, then require the later Horizon operation ID as the recovery target. The generic single-payment methods do not check pairs. Payroll must still confirm that the second transfer was unintended. Two matching transfers alone cannot prove that.

Two teams report the same payment under different ticket IDs. The first report returns an accepted case ID. The second returns `duplicate_payment`. This offline example uses a shared in-memory registry. Store the payment reference atomically in your own database before opening a case. The deployed contract only knows the case ID.

**Recovery limits.** A holder can commit tokens to an open sell offer. Recovery fails if it would leave less than the outstanding selling liabilities. The cap limits what can be taken and does not guarantee collection. Losing either executor key permanently blocks recovery on this deployment because both signatures are required and there is no key rotation.

## Verify on Stellar

The [repeated correction receipts](deployments/repeated-correction.json) identify the comparison issuer and both withdrawals. The details below cover the boundary cases.

<details>
<summary>Transaction history, issuer lock and individual amount checks</summary>

**All seven transactions below were signed and recorded on Stellar testnet**, including the failed attempts. The first row uses a separate token to show what happens without ClawCap. The remaining rows use BONUSD, an earlier run.

| Action | Result | Stellar Expert |
|---|---|---|
| Plain issuer removes 101 UNCAPUSD | Succeeded · 500 → 399 | [`9d0f2efa…a4b930`](https://stellar.expert/explorer/testnet/tx/9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930) |
| Support opens a case for 100 BONUSD | Case opened | [`dc0d5f33…ce7dc3`](https://stellar.expert/explorer/testnet/tx/dc0d5f33cdbd4ebcb39e36ec714ae00fe7780f5c4f878626ed6d51c0cace7dc3) |
| Officers request 101 | Rejected · 500 remains | [`d104ea21…f9384e`](https://stellar.expert/explorer/testnet/tx/d104ea219e827d95c43c0add4b72f36ebc2161ff036acdc5f3963ec39ef9384e) |
| Officers request all 500 | Rejected · 500 remains | [`6a58360e…b47e78`](https://stellar.expert/explorer/testnet/tx/6a58360eed037c380e8b816aed78789ab493b17131a49fc204646aaed5b47e78) |
| Both officers approve 100 | Succeeded · 500 → 400 | [`bdefb893…1ad4cf`](https://stellar.expert/explorer/testnet/tx/bdefb89352c3143686828b4247bd47129983d35f5316921d8c96ed7f3b1ad4cf) |
| Officers request one more unit | Rejected · 400 remains | [`de337684…e2fc67`](https://stellar.expert/explorer/testnet/tx/de3376844ef334f41539471522724a76a07ce42db5f12ca51494912323e2fc67) |
| An executor tries to open another case | Rejected · wrong role | [`a35a2c08…188f13`](https://stellar.expert/explorer/testnet/tx/a35a2c0810bdcbfbede07a634d73112466c7dddd85c83de58fe654d79d188f13) |

RPC diagnostics confirmed `Error(Contract, #11)` (`ExceedsCaseCap`) for the three over-limit requests on 20 December 2026 UTC. The [comic](web/src/stellar.ts) runs its own read-only simulation, so your click creates no transaction.

**Why is there no transaction for the Classic bypass?** The network rejected the locked issuer’s direct clawback with `tx_bad_auth` before ledger inclusion. Check the [issuer account](https://horizon-testnet.stellar.org/accounts/GA5X5NT5BKE2D2BL66Z4E7IXDL2VIWGVOARCPSXS46T7HTXJLOMXX6GY) for the zero master weight and absence of active signers.

[Contract on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CA5M4QKCG4PETEIHOQKBITO7DPGCEHAUQZ3FVIXRYTZ3EMW3D657HJCH) · [Deployment details](deployments/testnet.json) · [Transaction hashes and balances](deployments/testnet-proof.json)

### Plain 2-of-2 multisig

A separate asset, `MSIGUSD`, needs two signatures for every operation. One signature was refused before reaching a ledger. With both, the issuer [took 101 to correct a mistake of 100](https://stellar.expert/explorer/testnet/tx/9597b1c02507a8d5bba0e596ebcb8f19a133cde6e390fc35e696c7eebf29c2d7), leaving 399. ClawCap refused the same amount on its own asset, `BONUSD`.

`pnpm verify:multisig` checks [the recorded comparison](deployments/multisig-comparison.json) on Horizon without keys. `pnpm compare:multisig` records a new one on disposable testnet accounts.

### Two partial recoveries

On a case capped at 100, [a first recovery of 60 succeeded](https://stellar.expert/explorer/testnet/tx/933c6219fa5034b3cfdf3892ff5d03aa7cba027839c90f260fba5587d7d93b32) and [a second 60 was refused](https://stellar.expert/explorer/testnet/tx/e0662023eb6715dc5980cab279223b415aa3987602f630784c2c11c060ec3700), leaving 440 of 500. This run uses another asset, `FRACUSD`, and a [separate contract](https://stellar.expert/explorer/testnet/contract/CCVRNQCHY6RFYEZEKP6FBBTWXIMMDZ3OEANB3VJDKSSAYHBPJQ7QMGQ7). `pnpm verify` checks it; `pnpm demo:fractional` records a new run.

</details>

## Design choices and next steps

- **A second case can take more:** the cap is per case. If Support opens a case under an unrelated ID and both officers sign it, another 100 can go. [The client example](examples/payment-reference/) lets each officer check the case ID, account and cap against the payment before signing.
- **Setup is one-way:** the supply is fixed, accounts cannot be frozen, and burned tokens cannot be replaced. An issuer that needs those controls needs a contract that also exposes them.
- **No cancellation:** an open case stays executable until it expires, and cases opened in different windows add up. A maximum expiry and a `close_case` function are the next contract changes.
- **A mistyped case uses up its ID:** if Support opens a case with too low a cap, or lets it expire, that payment’s ID cannot be reused. Recovering the rest needs a case under another ID, which the officers’ check refuses, so they must agree on it separately. Fixing this needs a contract change.
- **Already-spent funds:** Clawback can only burn tokens still in the holder’s account; any shortfall requires an off-chain repayment flow.
- **Separate deploy and `init`:** `init` is called after deployment rather than in a Soroban `__constructor`. Deployers must verify `get_config()` matches the expected roles and bounds before calling `sac.set_admin(clawcap)` and locking the Classic issuer key.

### Field validation

No payroll team has piloted the prototype yet. The next step is to compare its case-opening rules with how an operator handles duplicates, shortfalls and exceptional orders.

[SDF’s Q3 2026 report](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work) describes U.S. Bank testing issuance, freeze and clawback on Stellar with the network’s built-in controls. It shows that a bank wants clawback, not that anyone has asked for a cap per case. That is what we still have to ask.

## License

[MIT](LICENSE)
