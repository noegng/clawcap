// Read-only verification of deployments/fractional-correction.json against Stellar testnet
// Horizon + Soroban RPC. No wallet or secret key required.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Account,
  BASE_FEE,
  Contract,
  Horizon,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
  type xdr,
} from '@stellar/stellar-sdk';
import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';
import {
  checkBalanceTransition,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  getAssetBalanceStroops,
  hasContractErrorCode,
  STROOPS_PER_UNIT,
  type HorizonAccountLike,
} from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACT_PATH = path.join(REPO_ROOT, 'deployments/fractional-correction.json');

async function simulateReadOnly(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const dummyAccount = new Account(sourcePublicKey, '0');
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(30)
    .build();
  return rpcServer.simulateTransaction(tx);
}

const formatUnits = (stroops: bigint): string => (stroops / STROOPS_PER_UNIT).toString();

async function main(): Promise<void> {
  const proof = JSON.parse(await fs.readFile(ARTIFACT_PATH, 'utf8')) as FractionalCorrectionProof;
  const horizon = new Horizon.Server(proof.horizonUrl);
  const rpcServer = new rpc.Server(proof.rpcUrl);
  const sac = new Contract(proof.sacContractId);
  const clawcap = new Contract(proof.clawcapContractId);
  const caseIdBytes = Buffer.from(proof.caseIdHex, 'hex');

  const checks: Array<[string, () => Promise<string>]> = [
    [
      'Artifact is a valid, secret-free cumulative cap proof (60 accepted, 60 refused on cap 100)',
      async () => {
        const res = checkFractionalCorrectionProof(proof);
        if (!res.valid) throw new Error(res.reason);
        return `asset=${proof.assetCode} contract=${proof.clawcapContractId} cap=${formatUnits(BigInt(proof.caseCapStroops))}`;
      },
    ],
    [
      'Disposable Classic issuer locked on Horizon & sac.admin() equals ClawCap',
      async () => {
        const issuerAccount = (await horizon.loadAccount(
          proof.issuerPublicKey,
        )) as unknown as HorizonAccountLike;
        const lock = checkIssuerLocked(issuerAccount);
        if (!lock.locked) throw new Error(lock.reason ?? 'Issuer account is not locked');

        const adminSim = await simulateReadOnly(rpcServer, proof.holderPublicKey, sac.call('admin'));
        if (!rpc.Api.isSimulationSuccess(adminSim) || !adminSim.result) {
          throw new Error(
            `sac.admin() simulation failed: ${'error' in adminSim ? adminSim.error : 'unknown'}`,
          );
        }
        const liveAdmin = String(scValToNative(adminSim.result.retval));
        if (liveAdmin !== proof.clawcapContractId) {
          throw new Error(`Expected SAC admin ${proof.clawcapContractId}, got ${liveAdmin}`);
        }
        return `issuer=${proof.issuerPublicKey} master_weight=0 sac.admin()=${liveAdmin}`;
      },
    ],
    [
      'First 60 clawback confirmed, live balance = 440, live case used = 60 / 100',
      async () => {
        const tx = await horizon.transactions().transaction(proof.firstClawback.txHash).call();
        if (!tx.successful) throw new Error(`First clawback tx ${tx.hash} failed`);

        const holderAccount = (await horizon.loadAccount(
          proof.holderPublicKey,
        )) as unknown as HorizonAccountLike;
        const liveBalance = getAssetBalanceStroops(
          holderAccount,
          proof.assetCode,
          proof.issuerPublicKey,
        );
        if (liveBalance === null) throw new Error(`Holder has no ${proof.assetCode} trustline`);

        const expectedAfter = BigInt(proof.firstClawback.balanceAfterStroops);
        if (liveBalance !== expectedAfter) {
          throw new Error(`Expected live balance ${expectedAfter}, got ${liveBalance}`);
        }
        const transition = checkBalanceTransition(
          proof.balanceBeforeStroops,
          liveBalance,
          proof.firstClawback.amountStroops,
        );
        if (!transition.valid) throw new Error(transition.reason ?? 'Balance mismatch');

        const caseSim = await simulateReadOnly(
          rpcServer,
          proof.holderPublicKey,
          clawcap.call('get_case', nativeToScVal(caseIdBytes, { type: 'bytes' })),
        );
        if (!rpc.Api.isSimulationSuccess(caseSim) || !caseSim.result) {
          throw new Error(
            `get_case simulation failed: ${'error' in caseSim ? caseSim.error : 'unknown'}`,
          );
        }
        const raw = scValToNative(caseSim.result.retval) as Record<string, unknown>;
        const liveCase = {
          cap: BigInt(raw.cap as bigint),
          used: BigInt(raw.used as bigint),
        };
        const liveCheck = checkFractionalLiveCase(proof, liveCase);
        if (!liveCheck.valid) throw new Error(liveCheck.reason);

        return `tx=${tx.hash} ledger=${tx.ledger_attr} balance=${formatUnits(liveBalance)} ${proof.assetCode} used=${formatUnits(liveCase.used)}/${formatUnits(liveCase.cap)}`;
      },
    ],
    [
      'Second 60 attempt failed on-chain & live RPC simulation rejects with Error(Contract, #11)',
      async () => {
        const failedTx = await horizon
          .transactions()
          .transaction(proof.secondClawbackAttempt.failedTxHash)
          .call();
        if (failedTx.successful) {
          throw new Error(`Second 60 tx ${failedTx.hash} unexpectedly succeeded`);
        }

        const sim = await simulateReadOnly(
          rpcServer,
          proof.executorAPublicKey,
          clawcap.call(
            'execute_clawback',
            nativeToScVal(caseIdBytes, { type: 'bytes' }),
            nativeToScVal(BigInt(proof.secondClawbackAttempt.amountStroops), { type: 'i128' }),
          ),
        );
        if (!hasContractErrorCode(sim, EXCEEDS_CASE_CAP_ERROR_CODE)) {
          const found = extractContractErrorCode(sim);
          throw new Error(
            `Expected Error(Contract, #11), got code=${String(found)} raw=${'error' in sim ? sim.error : 'success'}`,
          );
        }
        return `failedTx=${failedTx.hash} ledger=${failedTx.ledger_attr} successful=false · live sim=Error(Contract, #11) [ExceedsCaseCap]`;
      },
    ],
  ];

  console.log('\n=== ClawCap Cumulative Cap Verification (60 accepted, 60 refused on cap 100) ===\n');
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
