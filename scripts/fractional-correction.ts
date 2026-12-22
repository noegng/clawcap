// Cumulative cap witness on a fresh, disposable Stellar testnet environment.
// Proves that on a case capped at 100, a first clawback of 60 succeeds (500 -> 440),
// and a second clawback of 60 fails with Error(Contract, #11) [ExceedsCaseCap] (60 + 60 = 120 > 100)
// without moving the holder balance (remains 440) or case usage (remains 60).
// Testnet only. Touches no existing deployment or account. Secret keys stay in memory only.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';
import {
  deployDisposable,
  HORIZON_URL,
  recordRefusedOperation,
  RPC_URL,
  simulateBudget,
  simulateSorobanOperation,
  submitSorobanOperation,
} from './lib/testnet.js';
import {
  assertNoSecretLeaks,
  checkBalanceTransition,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  hasContractErrorCode,
} from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(REPO_ROOT, 'deployments/fractional-correction.json');
const WASM_PATH = path.join(REPO_ROOT, 'target/wasm32v1-none/release/clawcap.wasm');

const ASSET_CODE = 'FRACUSD';
const INITIAL_BALANCE_STROOPS = 5_000_000_000n; // 500 FRACUSD
const CASE_CAP_STROOPS = 1_000_000_000n; // 100 FRACUSD
const FIRST_CLAWBACK_STROOPS = 600_000_000n; // 60 FRACUSD
const SECOND_CLAWBACK_STROOPS = 600_000_000n; // 60 FRACUSD (60 + 60 = 120 > 100)
const REMAINING_CAP_STROOPS = 400_000_000n; // 40 FRACUSD (valid sibling call for footprint budget)

async function main(): Promise<void> {
  let wasmBytes: Buffer;
  try {
    wasmBytes = await fs.readFile(WASM_PATH);
  } catch {
    throw new Error(
      `Missing ${path.relative(REPO_ROOT, WASM_PATH)}. Build it first with: stellar contract build`,
    );
  }

  const {
    rpcServer,
    issuerPublicKey,
    clawcap,
    sacContractId,
    clawcapContractId,
    opener,
    executorA,
    executorB,
    holder,
    readHolderBalance,
    readCase,
  } = await deployDisposable({
    wasm: wasmBytes,
    assetCode: ASSET_CODE,
    payments: ['500'],
    maxCaseCap: CASE_CAP_STROOPS,
    maxWindowCap: 2_000_000_000n,
    windowLedgers: 17_280,
  });
  const balanceBefore = await readHolderBalance();
  if (balanceBefore !== INITIAL_BALANCE_STROOPS) {
    throw new Error(`Expected initial balance ${INITIAL_BALANCE_STROOPS}, got ${balanceBefore}`);
  }

  // Open a cap-100 case expiring ~35 days out so judges can verify live RPC simulations.
  const caseIdBytes = crypto.randomBytes(32);
  const caseIdHex = caseIdBytes.toString('hex');
  const latestLedger = (await rpcServer.getLatestLedger()).sequence;
  const expiryLedger = latestLedger + 600_000;

  console.log(`[case] Opening case with cap=100 FRACUSD, expiry=${expiryLedger}...`);
  const openRes = await submitSorobanOperation(
    rpcServer,
    opener,
    clawcap.call(
      'open_case',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      new Address(holder.publicKey()).toScVal(),
      nativeToScVal(CASE_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(expiryLedger, { type: 'u32' }),
    ),
  );

  const clawback = (amount: bigint) =>
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(amount, { type: 'i128' }),
    );

  // Step 1: Execute 60 FRACUSD (500 -> 440, used = 60)
  console.log('[1/2] Executing first clawback of 60 FRACUSD (2/2 executors)...');
  const firstRes = await submitSorobanOperation(
    rpcServer,
    executorA,
    clawback(FIRST_CLAWBACK_STROOPS),
    [executorB],
  );
  const balanceAfterFirst = await readHolderBalance();
  const transition = checkBalanceTransition(balanceBefore, balanceAfterFirst, FIRST_CLAWBACK_STROOPS);
  if (!transition.valid) throw new Error(`First clawback balance mismatch: ${transition.reason}`);
  const caseAfterFirst = await readCase(caseIdBytes);
  console.log(
    `[1/2] Confirmed tx=${firstRes.hash} ledger=${firstRes.result.ledger} balance=${balanceAfterFirst} used=${caseAfterFirst.used}/${caseAfterFirst.cap}`,
  );

  // Step 2: Simulate second 60 FRACUSD -> Error(Contract, #11), then record real failed tx on-chain
  console.log('[2/2] Simulating second clawback of 60 FRACUSD (60 + 60 = 120 > 100)...');
  const simSecond = await simulateSorobanOperation(
    rpcServer,
    executorA.publicKey(),
    clawback(SECOND_CLAWBACK_STROOPS),
  );
  if (!hasContractErrorCode(simSecond, EXCEEDS_CASE_CAP_ERROR_CODE)) {
    throw new Error(
      `Expected Error(Contract, #11) for second 60 FRACUSD, got: ${JSON.stringify(simSecond)}`,
    );
  }

  console.log('[2/2] Recording signed failed transaction on testnet for second 60 FRACUSD...');
  const failedSecond = await recordRefusedOperation(
    rpcServer,
    executorA,
    clawback(SECOND_CLAWBACK_STROOPS),
    await simulateBudget(rpcServer, executorA, clawback(REMAINING_CAP_STROOPS)),
    EXCEEDS_CASE_CAP_ERROR_CODE,
    executorB,
  );
  const balanceAfterSecond = await readHolderBalance();
  const caseAfterSecond = await readCase(caseIdBytes);
  if (balanceAfterSecond !== balanceAfterFirst) {
    throw new Error(
      `Balance moved after failed second clawback: ${balanceAfterFirst} -> ${balanceAfterSecond}`,
    );
  }
  console.log(
    `[2/2] Recorded failed tx=${failedSecond.hash} ledger=${failedSecond.ledger} balance=${balanceAfterSecond} (unchanged) used=${caseAfterSecond.used}/${caseAfterSecond.cap}`,
  );

  const proof: FractionalCorrectionProof = {
    network: 'testnet',
    horizonUrl: HORIZON_URL,
    rpcUrl: RPC_URL,
    assetCode: ASSET_CODE,
    issuerPublicKey,
    sacContractId,
    clawcapContractId,
    openerPublicKey: opener.publicKey(),
    executorAPublicKey: executorA.publicKey(),
    executorBPublicKey: executorB.publicKey(),
    holderPublicKey: holder.publicKey(),
    caseIdHex,
    caseCapStroops: CASE_CAP_STROOPS.toString(),
    balanceBeforeStroops: balanceBefore.toString(),
    openCase: {
      txHash: openRes.hash,
      ledger: openRes.result.ledger,
      expiryLedger,
    },
    firstClawback: {
      amountStroops: FIRST_CLAWBACK_STROOPS.toString(),
      txHash: firstRes.hash,
      ledger: firstRes.result.ledger,
      balanceAfterStroops: balanceAfterFirst.toString(),
      usedAfterStroops: caseAfterFirst.used.toString(),
    },
    secondClawbackAttempt: {
      amountStroops: SECOND_CLAWBACK_STROOPS.toString(),
      failedTxHash: failedSecond.hash,
      ledger: failedSecond.ledger,
      error: 'Error(Contract, #11)',
      balanceAfterStroops: balanceAfterSecond.toString(),
      usedAfterStroops: caseAfterSecond.used.toString(),
    },
    recordedAt: new Date().toISOString(),
  };

  assertNoSecretLeaks(proof, 'deployments/fractional-correction.json');
  const artifactCheck = checkFractionalCorrectionProof(proof);
  if (!artifactCheck.valid) throw new Error(`Artifact invalid: ${artifactCheck.reason}`);
  const liveCaseCheck = checkFractionalLiveCase(proof, caseAfterSecond);
  if (!liveCaseCheck.valid) throw new Error(`Live case invalid: ${liveCaseCheck.reason}`);

  await fs.writeFile(OUTPUT, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  console.log(`\n[DONE] ${path.relative(REPO_ROOT, OUTPUT)} written. Verify with: pnpm verify`);
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});
