import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';
import { checkTwoOfTwoIssuer } from './lib/multisig-core.js';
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
  assertNoSecretLeaks,
  checkBalanceTransition,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  getAssetBalanceStroops,
  hasContractErrorCode,
  type HorizonAccountLike,
  type TestnetDeployment,
  type TestnetProof,
} from './lib/verify-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEPLOYMENTS_DIR = path.join(REPO_ROOT, 'deployments');

const NETWORK_PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
const OVER_CAP_STROOPS = 1_010_000_000n; // 101 BONUSD
const REPLAY_STROOPS = 10_000_000n; // 1 BONUSD
const EXPECTED_HOLDER_AFTER_STROOPS = 4_000_000_000n; // 400 BONUSD

interface CheckOutcome {
  name: string;
  passed: boolean;
  detail: string;
}

async function simulateReadOnly(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const dummyAccount = new Account(sourcePublicKey, '0');
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(30)
    .build();
  return rpcServer.simulateTransaction(tx);
}

async function runCheck(
  name: string,
  fn: () => Promise<string>,
): Promise<CheckOutcome> {
  try {
    const detail = await fn();
    return { name, passed: true, detail };
  } catch (err) {
    return {
      name,
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main(): Promise<void> {
  const deploymentPath = path.join(DEPLOYMENTS_DIR, 'testnet.json');
  const proofPath = path.join(DEPLOYMENTS_DIR, 'testnet-proof.json');

  const deployment = JSON.parse(await fs.readFile(deploymentPath, 'utf8')) as TestnetDeployment;
  const proof = JSON.parse(await fs.readFile(proofPath, 'utf8')) as TestnetProof;

  const horizon = new Horizon.Server(deployment.horizonUrl);
  const rpcServer = new rpc.Server(deployment.rpcUrl);
  const sac = new Contract(deployment.sacContractId);
  const clawcap = new Contract(deployment.clawcapContractId);
  const caseIdBytes = Buffer.from(proof.caseIdHex, 'hex');

  const checks: CheckOutcome[] = [];

  // 1. Artifact hygiene: zero secret keys in JSON artifacts
  checks.push(
    await runCheck('Artifacts contain no Stellar secret keys', async () => {
      assertNoSecretLeaks(deployment, 'deployments/testnet.json');
      assertNoSecretLeaks(proof, 'deployments/testnet-proof.json');
      return 'No S... secret keys detected in testnet.json or testnet-proof.json';
    }),
  );

  // 2. Classic issuer account permanently locked on Horizon
  checks.push(
    await runCheck('Classic issuer account locked on Horizon', async () => {
      const issuerAccount = (await horizon.loadAccount(
        deployment.issuerPublicKey,
      )) as unknown as HorizonAccountLike;
      const lock = checkIssuerLocked(issuerAccount);
      if (!lock.locked) {
        throw new Error(lock.reason ?? 'Issuer account is not locked');
      }
      return `issuer=${deployment.issuerPublicKey} master_weight=0 active_signers=0`;
    }),
  );

  // 3. SAC admin() equals clawcapContractId
  checks.push(
    await runCheck('SAC admin() equals clawcapContractId', async () => {
      const sim = await simulateReadOnly(rpcServer, deployment.holderPublicKey, sac.call('admin'));
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
        throw new Error(`sac.admin() simulation failed: ${'error' in sim ? sim.error : 'unknown'}`);
      }
      const liveAdmin = String(scValToNative(sim.result.retval));
      if (liveAdmin !== deployment.clawcapContractId) {
        throw new Error(
          `Expected SAC admin ${deployment.clawcapContractId}, got ${liveAdmin}`,
        );
      }
      return `sac.admin() === ${liveAdmin}`;
    }),
  );

  // 4. accept100TxHash confirmed on testnet + live holder balance = 400 BONUSD
  checks.push(
    await runCheck('100 BONUSD clawback tx confirmed & holder balance = 400 BONUSD', async () => {
      const txRecord = await horizon.transactions().transaction(proof.accept100TxHash).call();
      if (!txRecord.successful) {
        throw new Error(`Transaction ${proof.accept100TxHash} was not successful`);
      }
      const holderAccount = (await horizon.loadAccount(
        deployment.holderPublicKey,
      )) as unknown as HorizonAccountLike;
      const liveBalance = getAssetBalanceStroops(
        holderAccount,
        deployment.assetCode,
        deployment.issuerPublicKey,
      );
      if (liveBalance === null) {
        throw new Error(`Holder has no ${deployment.assetCode} trustline`);
      }
      if (liveBalance !== EXPECTED_HOLDER_AFTER_STROOPS) {
        throw new Error(
          `Expected live holder balance ${EXPECTED_HOLDER_AFTER_STROOPS} stroops (400 ${deployment.assetCode}), got ${liveBalance}`,
        );
      }
      const transition = checkBalanceTransition(
        proof.holderBalanceBefore,
        liveBalance,
        proof.caseCap,
      );
      if (!transition.valid) {
        throw new Error(transition.reason ?? 'Invalid balance transition');
      }
      return `tx=${proof.accept100TxHash} ledger=${txRecord.ledger_attr} balance=400 ${deployment.assetCode} (500 -> 400)`;
    }),
  );

  // 5. Read-only simulation: execute_clawback(caseId, 101 BONUSD) -> Error(Contract, #11)
  checks.push(
    await runCheck('Simulation execute_clawback(101 BONUSD) fails with Error(Contract, #11)', async () => {
      const sim = await simulateReadOnly(
        rpcServer,
        deployment.executorAPublicKey,
        clawcap.call(
          'execute_clawback',
          nativeToScVal(caseIdBytes, { type: 'bytes' }),
          nativeToScVal(OVER_CAP_STROOPS, { type: 'i128' }),
        ),
      );
      if (!hasContractErrorCode(sim, EXCEEDS_CASE_CAP_ERROR_CODE)) {
        const found = extractContractErrorCode(sim);
        throw new Error(
          `Expected Error(Contract, #11), got code=${String(found)} raw=${'error' in sim ? sim.error : 'success'}`,
        );
      }
      return 'Rejected with Error(Contract, #11) [ExceedsCaseCap]';
    }),
  );

  for (const amount of [1_000_000_000n, REPLAY_STROOPS]) {
    checks.push(
      await runCheck(`Repeat recovery of ${amount / 10_000_000n} BONUSD on the exhausted case`, async () => {
        const sim = await simulateReadOnly(
          rpcServer,
          deployment.executorAPublicKey,
          clawcap.call(
            'execute_clawback',
            nativeToScVal(caseIdBytes, { type: 'bytes' }),
            nativeToScVal(amount, { type: 'i128' }),
          ),
        );
        if (!hasContractErrorCode(sim, EXCEEDS_CASE_CAP_ERROR_CODE)) {
          const found = extractContractErrorCode(sim);
          throw new Error(
            `Expected Error(Contract, #11), got code=${String(found)} raw=${'error' in sim ? sim.error : 'success'}`,
          );
        }
        return 'Rejected with Error(Contract, #11) [ExceedsCaseCap]';
      }),
    );

  }

  checks.push(await runCheck('Two separately signed corrections of 100 on the comparison issuer', async () => {
    const record = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'deployments/repeated-correction.json'), 'utf8'));
    const account = await horizon.loadAccount(record.issuer);
    if (!checkTwoOfTwoIssuer(account as unknown as HorizonAccountLike).valid) throw new Error('Issuer thresholds changed');
    const hashes = new Set<string>();
    for (const {hash} of record.receipts) {
      const tx = await horizon.transactions().transaction(hash).call();
      const {records} = await horizon.operations().forTransaction(hash).call();
      const op = records[0];
      if (!tx.successful || tx.signatures.length !== 2 || tx.source_account !== record.issuer ||
          records.length !== 1 || op?.type !== 'clawback' || op.from !== record.holder ||
          op.asset_issuer !== record.issuer || op.asset_code !== 'MSIGUSD' || op.amount !== '100.0000000') {
        throw new Error('Unexpected correction ' + hash);
      }
      hashes.add(hash);
    }
    const holder = await horizon.loadAccount(record.holder);
    if (hashes.size !== 2 || record.receipts.length !== 2 ||
      getAssetBalanceStroops(holder as unknown as HorizonAccountLike, 'MSIGUSD', record.issuer) !== 3_000_000_000n) {
      throw new Error('Expected two corrections and 300 remaining');
    }
    return '500 → 400 → 300 MSIGUSD';
  }));

  // Cumulative fractional cap witness (separate disposable FRACUSD deployment)
  checks.push(
    await runCheck(
      'Cumulative cap witness (FRACUSD): 60 accepted (500 -> 440), second 60 refused (#11)',
      async () => {
        const frac = JSON.parse(
          await fs.readFile(path.join(DEPLOYMENTS_DIR, 'fractional-correction.json'), 'utf8'),
        ) as FractionalCorrectionProof;
        const artifactCheck = checkFractionalCorrectionProof(frac);
        if (!artifactCheck.valid) throw new Error(artifactCheck.reason);

        const fracContract = new Contract(frac.clawcapContractId);
        const fracCaseBytes = Buffer.from(frac.caseIdHex, 'hex');
        const [firstTx, secondTx, holderAccount, caseSim, retrySim] = await Promise.all([
          horizon.transactions().transaction(frac.firstClawback.txHash).call(),
          horizon.transactions().transaction(frac.secondClawbackAttempt.failedTxHash).call(),
          horizon.loadAccount(frac.holderPublicKey),
          simulateReadOnly(
            rpcServer,
            frac.holderPublicKey,
            fracContract.call('get_case', nativeToScVal(fracCaseBytes, { type: 'bytes' })),
          ),
          simulateReadOnly(
            rpcServer,
            frac.executorAPublicKey,
            fracContract.call(
              'execute_clawback',
              nativeToScVal(fracCaseBytes, { type: 'bytes' }),
              nativeToScVal(BigInt(frac.secondClawbackAttempt.amountStroops), { type: 'i128' }),
            ),
          ),
        ]);

        if (!firstTx.successful) throw new Error(`First 60 tx ${firstTx.hash} was not successful`);
        if (secondTx.successful) throw new Error(`Second 60 tx ${secondTx.hash} unexpectedly succeeded`);

        const liveBalance = getAssetBalanceStroops(
          holderAccount as unknown as HorizonAccountLike,
          frac.assetCode,
          frac.issuerPublicKey,
        );
        if (liveBalance !== BigInt(frac.firstClawback.balanceAfterStroops)) {
          throw new Error(`Expected live ${frac.assetCode} balance 440, got ${String(liveBalance)}`);
        }

        if (!rpc.Api.isSimulationSuccess(caseSim) || !caseSim.result) {
          throw new Error('Failed to read cumulative case on RPC');
        }
        const rawCase = scValToNative(caseSim.result.retval) as Record<string, unknown>;
        const liveCaseCheck = checkFractionalLiveCase(frac, {
          cap: BigInt(rawCase.cap as bigint),
          used: BigInt(rawCase.used as bigint),
        });
        if (!liveCaseCheck.valid) throw new Error(liveCaseCheck.reason);

        if (!hasContractErrorCode(retrySim, EXCEEDS_CASE_CAP_ERROR_CODE)) {
          throw new Error(
            `Expected Error(Contract, #11) on second 60 simulation, got ${String(extractContractErrorCode(retrySim))}`,
          );
        }
        return `tx1=${firstTx.hash} (500 -> 440) · failedTx2=${secondTx.hash} (Error(Contract, #11), balance unchanged)`;
      },
    ),
  );

  // 7. Side-by-side baseline: standard issuer WITHOUT ClawCap allowed 101 UNCAPUSD (500 -> 399)
  checks.push(
    await runCheck(
      'Side-by-side baseline: standard issuer (no ClawCap) allowed 101 UNCAPUSD (500 -> 399)',
      async () => {
        const txRecord = await horizon
          .transactions()
          .transaction(proof.baselineAccept101TxHash)
          .call();
        if (!txRecord.successful) {
          throw new Error(`Baseline tx ${proof.baselineAccept101TxHash} was not successful`);
        }
        const holderAccount = (await horizon.loadAccount(
          deployment.holderPublicKey,
        )) as unknown as HorizonAccountLike;
        const liveBaseline = getAssetBalanceStroops(
          holderAccount,
          proof.baselineAssetCode,
          proof.baselineIssuerPublicKey,
        );
        if (liveBaseline !== 3_990_000_000n) {
          throw new Error(
            `Expected 399 ${proof.baselineAssetCode} (3990000000 stroops), got ${String(liveBaseline)}`,
          );
        }
        const transition = checkBalanceTransition(
          proof.baselineBalanceBefore,
          liveBaseline,
          OVER_CAP_STROOPS,
        );
        if (!transition.valid) {
          throw new Error(transition.reason ?? 'Invalid baseline balance transition');
        }
        return `tx=${proof.baselineAccept101TxHash} ledger=${txRecord.ledger_attr} balance=399 ${proof.baselineAssetCode} (500 -> 399 without ClawCap)`;
      },
    ),
  );

  console.log('\n=== ClawCap Testnet Independent Verification ===\n');
  let failedCount = 0;
  for (const check of checks) {
    const tag = check.passed ? '[PASS]' : '[FAIL]';
    console.log(`${tag} ${check.name}`);
    console.log(`       ${check.detail}`);
    if (!check.passed) {
      failedCount += 1;
    }
  }

  console.log(
    `\nSummary: ${checks.length - failedCount}/${checks.length} checks passed.\n`,
  );

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[FAIL] Verification aborted:', err instanceof Error ? err.message : err);
  process.exit(1);
});
