// Read-only check of deployments/multisig-comparison.json against Horizon testnet. No key needed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Horizon, xdr } from '@stellar/stellar-sdk';
import { checkMultisigComparisonProof, checkTwoOfTwoIssuer, type MultisigComparisonProof } from './lib/multisig-core.js';
import { getAssetBalanceStroops, type HorizonAccountLike } from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');

async function main(): Promise<void> {
  const proof = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, 'deployments/multisig-comparison.json'), 'utf8'),
  ) as MultisigComparisonProof;

  const checks: Array<[string, () => Promise<string>]> = [
    ['Artifact is a valid testnet comparison with no secret key', async () => {
      const res = checkMultisigComparisonProof(proof);
      if (!res.valid) throw new Error(res.reason);
      return `one signature -> ${proof.oneSignature.result}; two signatures -> 101 taken; ClawCap -> ${proof.clawcapReference.error}`;
    }],
    ['Plain issuer is a 2-of-2 on Horizon (one signature cannot claw back)', async () => {
      const res = checkTwoOfTwoIssuer((await horizon.loadAccount(proof.issuerPublicKey)) as unknown as HorizonAccountLike);
      if (!res.valid) throw new Error(res.reason);
      const sameSigners = res.signers.every((key) => proof.signerPublicKeys.includes(key));
      if (!sameSigners) throw new Error('signers differ from artifact');
      return `issuer=${proof.issuerPublicKey} master_weight=0 signers=1+1 med_threshold=2`;
    }],
    ['Two signatures took 101 on a 100 dispute (500 -> 399)', async () => {
      const tx = await horizon.transactions().transaction(proof.twoSignatures.txHash).call();
      if (!tx.successful || tx.signatures.length < 2) throw new Error('transaction missing, failed or under-signed');
      const ops = await horizon.operations().forTransaction(tx.hash).call();
      const op = ops.records[0] as unknown as { type: string; amount?: string; from?: string; asset_code?: string; asset_issuer?: string };
      if (
        ops.records.length !== 1 || op.type !== 'clawback' || op.amount !== '101.0000000' || op.from !== proof.holderPublicKey ||
        op.asset_code !== proof.assetCode || op.asset_issuer !== proof.issuerPublicKey
      ) {
        throw new Error(`unexpected operation ${JSON.stringify(op)}`);
      }
      const live = getAssetBalanceStroops(
        (await horizon.loadAccount(proof.holderPublicKey)) as unknown as HorizonAccountLike,
        proof.assetCode,
        proof.issuerPublicKey,
      );
      if (live !== BigInt(proof.twoSignatures.balanceAfterStroops)) throw new Error(`live balance ${live}`);
      return `tx=${tx.hash} ledger=${tx.ledger_attr} signatures=${tx.signatures.length} balance=399 ${proof.assetCode}`;
    }],
    ['ClawCap refused the same 101 on its 100 case (recorded failed tx)', async () => {
      const tx = await horizon.transactions().transaction(proof.clawcapReference.failedTxHash).call();
      if (tx.successful) throw new Error('ClawCap reference transaction unexpectedly succeeded');
      const ops = await horizon.operations().forTransaction(tx.hash).call();
      const op = ops.records[0] as unknown as { type: string; parameters?: { value: string }[] };
      // The full decode (contract, case, amount) is in pnpm verify; here: one contract call to execute_clawback.
      const fn = xdr.ScVal.scvSymbol('execute_clawback').toXDR('base64');
      if (ops.records.length !== 1 || op.type !== 'invoke_host_function' || op.parameters?.[1]?.value !== fn) {
        throw new Error('the reference is not a single execute_clawback call');
      }
      return `tx=${tx.hash} ledger=${tx.ledger_attr} successful=false (${proof.clawcapReference.error}, run pnpm verify for the live simulation)`;
    }],
  ];

  console.log('\n=== Plain 2-of-2 multisig vs ClawCap ===\n');
  let failed = 0;
  for (const [name, run] of checks) {
    try {
      console.log(`[PASS] ${name}\n       ${await run()}`);
    } catch (err) {
      failed += 1;
      console.log(`[FAIL] ${name}\n       ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`\nSummary: ${checks.length - failed}/${checks.length} checks passed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FAIL] Verification aborted:', err instanceof Error ? err.message : err);
  process.exit(1);
});
