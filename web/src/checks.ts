// The checks of `pnpm verify` (scripts/verify-demo.ts), `pnpm verify:fractional`,
// and `pnpm verify:multisig` (scripts/verify-multisig.ts), run from the browser.
import {
  Account,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk/base';
import fractionalJson from '../../deployments/fractional-correction.json';
import {
  checkFractionalCorrectionProof,
  type FractionalCorrectionProof,
} from '../../scripts/lib/fractional-core';
import {
  checkMultisigComparisonProof,
  checkTwoOfTwoIssuer,
} from '../../scripts/lib/multisig-core';
import {
  checkBalanceTransition,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  findSecretLeaks,
  getAssetBalanceStroops,
  type IssuerLockCheckResult,
} from '../../scripts/lib/verify-core';
import { evaluateMultisigTwoSigState } from './multisig-view';
import {
  CONTRACT_ERRORS,
  deployment,
  horizonAccount,
  horizonTransaction,
  multisigComparison,
  NetworkError,
  proof,
  readSacAdmin,
  simulateClawback,
  type HorizonTx,
  type Simulation,
} from './stellar';

export const DRAIN_STROOPS = 5_000_000_000n; // 500 BONUSD, Kofi's whole payout
export const OVER_CAP_STROOPS = 1_010_000_000n; // 101 BONUSD
export const REPLAY_STROOPS = 10_000_000n; // 1 BONUSD
export const EXPECTED_HOLDER_AFTER_STROOPS = 4_000_000_000n; // 400 BONUSD

export const CHECK_NAMES = [
  'No secrets in artifacts',
  'Classic issuer locked on Horizon',
  'sac.admin() equals clawcapContractId',
  '100 BONUSD clawback tx confirmed & live holder balance = 400 BONUSD',
  'Live RPC simulation execute_clawback(101 BONUSD) fails with Error(Contract, #11)',
  'Live RPC simulation execute_clawback(+1 BONUSD) fails with Error(Contract, #11)',
  'Side-by-side baseline: standard issuer (no ClawCap) allowed 101 UNCAPUSD (500 → 399)',
  'Cumulative cap witness (FRACUSD): 60 accepted (500 → 440), second 60 refused (#11)',
] as const;

const fractional = fractionalJson as FractionalCorrectionProof;

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function simulateFractionalRetry(): Promise<{ code: number | null; latestLedger: number }> {
  const contract = new Contract(fractional.clawcapContractId);
  const op = contract.call(
    'execute_clawback',
    xdr.ScVal.scvBytes(hexToBytes(fractional.caseIdHex)),
    nativeToScVal(BigInt(fractional.secondClawbackAttempt.amountStroops), { type: 'i128' }),
  );
  const tx = new TransactionBuilder(new Account(fractional.executorAPublicKey, '0'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(30)
    .build();

  let response: Response;
  try {
    response = await fetch(fractional.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'simulateTransaction',
        params: { transaction: tx.toXDR() },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new NetworkError(
      `${new URL(fractional.rpcUrl).host} unreachable (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!response.ok) {
    throw new NetworkError(`${new URL(fractional.rpcUrl).host} answered HTTP ${response.status}`);
  }
  const body = (await response.json()) as {
    result?: { latestLedger: number; error?: string };
    error?: { message?: string };
  };
  if (!body.result) {
    throw new NetworkError(`RPC error: ${body.error?.message ?? 'empty response'}`);
  }
  if (!body.result.error) {
    return { code: null, latestLedger: body.result.latestLedger };
  }
  return {
    code: extractContractErrorCode(body.result.error),
    latestLedger: body.result.latestLedger,
  };
}

export type CheckOutcome =
  | { status: 'pass'; detail: string }
  | { status: 'fail'; detail: string; network: boolean };

/** Live facts gathered along the way, shown in the case-file panel. */
export interface LiveFacts {
  issuer?: IssuerLockCheckResult;
  sacAdmin?: string;
  holderBalanceStroops?: bigint;
  tx?: HorizonTx;
}

async function outcome(fn: () => Promise<string>): Promise<CheckOutcome> {
  try {
    return { status: 'pass', detail: await fn() };
  } catch (err) {
    return {
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
      network: err instanceof NetworkError,
    };
  }
}

export function describeRejection(sim: Simulation): string {
  if (sim.ok) {
    return 'simulation succeeded (nothing submitted)';
  }
  if (sim.code === null) {
    return sim.error.split('\n')[0] ?? sim.error;
  }
  return `Error(Contract, #${sim.code}) ${CONTRACT_ERRORS[sim.code] ?? 'Unknown'}`;
}

async function expectExceedsCaseCap(amount: bigint): Promise<string> {
  const sim = await simulateClawback(amount);
  if (sim.ok || sim.code !== EXCEEDS_CASE_CAP_ERROR_CODE) {
    throw new Error(`Expected Error(Contract, #11), got ${describeRejection(sim)}`);
  }
  return `Rejected with ${describeRejection(sim)} · ledger ${sim.latestLedger} · ${sim.latencyMs} ms`;
}

/** Runs every check concurrently; `onResult` fires as soon as each one settles. */
export async function runChecks(
  facts: LiveFacts,
  onResult: (index: number, result: CheckOutcome) => void,
): Promise<void> {
  const tasks: (() => Promise<string>)[] = [
    async () => {
      const leaks = [...findSecretLeaks(deployment), ...findSecretLeaks(proof)];
      if (leaks.length > 0) {
        throw new Error(`Secret key pattern found at ${leaks.join(', ')}`);
      }
      return 'No S… secret key in testnet.json or testnet-proof.json';
    },
    async () => {
      const lock = checkIssuerLocked(await horizonAccount(deployment.issuerPublicKey));
      facts.issuer = lock;
      if (!lock.locked) {
        throw new Error(lock.reason ?? 'Issuer account is not locked');
      }
      return 'master_weight = 0 · active_signers = 0';
    },
    async () => {
      const { admin } = await readSacAdmin();
      facts.sacAdmin = admin;
      if (admin !== deployment.clawcapContractId) {
        throw new Error(`Expected ${deployment.clawcapContractId}, got ${admin}`);
      }
      return `sac.admin() = ${admin}`;
    },
    async () => {
      const [tx, holder] = await Promise.all([
        horizonTransaction(proof.accept100TxHash),
        horizonAccount(deployment.holderPublicKey),
      ]);
      facts.tx = tx;
      if (!tx.successful) {
        throw new Error(`Transaction ${tx.hash} was not successful`);
      }
      const balance = getAssetBalanceStroops(holder, deployment.assetCode, deployment.issuerPublicKey);
      if (balance === null) {
        throw new Error(`Holder has no ${deployment.assetCode} trustline`);
      }
      facts.holderBalanceStroops = balance;
      if (balance !== EXPECTED_HOLDER_AFTER_STROOPS) {
        throw new Error(`Expected live balance 400 ${deployment.assetCode}, got ${balance} stroops`);
      }
      const transition = checkBalanceTransition(proof.holderBalanceBefore, balance, proof.caseCap);
      if (!transition.valid) {
        throw new Error(transition.reason ?? 'Invalid balance transition');
      }
      return `tx confirmed in ledger ${tx.ledger} · balance 500 → 400 ${deployment.assetCode}`;
    },
    () => expectExceedsCaseCap(OVER_CAP_STROOPS),
    () => expectExceedsCaseCap(REPLAY_STROOPS),
    async () => {
      const [tx, holder] = await Promise.all([
        horizonTransaction(proof.baselineAccept101TxHash),
        horizonAccount(deployment.holderPublicKey),
      ]);
      if (!tx.successful) {
        throw new Error(`Baseline tx ${tx.hash} was not successful`);
      }
      const baselineBalance = getAssetBalanceStroops(
        holder,
        proof.baselineAssetCode,
        proof.baselineIssuerPublicKey,
      );
      if (baselineBalance !== 3_990_000_000n) {
        throw new Error(
          `Expected 399 ${proof.baselineAssetCode} (3990000000 stroops), got ${String(baselineBalance)}`,
        );
      }
      const transition = checkBalanceTransition(
        proof.baselineBalanceBefore,
        baselineBalance,
        OVER_CAP_STROOPS,
      );
      if (!transition.valid) {
        throw new Error(transition.reason ?? 'Invalid baseline balance transition');
      }
      return `tx confirmed in ledger ${tx.ledger} · balance 500 → 399 ${proof.baselineAssetCode} without ClawCap`;
    },
    async () => {
      const artifact = checkFractionalCorrectionProof(fractional);
      if (!artifact.valid) throw new Error(artifact.reason);
      const [firstTx, secondTx, holder, sim] = await Promise.all([
        horizonTransaction(fractional.firstClawback.txHash),
        horizonTransaction(fractional.secondClawbackAttempt.failedTxHash),
        horizonAccount(fractional.holderPublicKey),
        simulateFractionalRetry(),
      ]);
      if (!firstTx.successful) {
        throw new Error(`First 60 tx ${firstTx.hash} was not successful`);
      }
      if (secondTx.successful) {
        throw new Error(`Second 60 tx ${secondTx.hash} unexpectedly succeeded`);
      }
      const liveBalance = getAssetBalanceStroops(
        holder,
        fractional.assetCode,
        fractional.issuerPublicKey,
      );
      if (liveBalance !== BigInt(fractional.firstClawback.balanceAfterStroops)) {
        throw new Error(
          `Expected live balance 440 ${fractional.assetCode}, got ${String(liveBalance)} stroops`,
        );
      }
      if (sim.code !== EXCEEDS_CASE_CAP_ERROR_CODE) {
        throw new Error(`Expected live RPC Error(Contract, #11), got ${String(sim.code)}`);
      }
      return `60 confirmed in ledger ${firstTx.ledger} · 2nd 60 failed in ledger ${secondTx.ledger} · live balance 440 ${fractional.assetCode} · sim Error(Contract, #11)`;
    },
  ];

  await Promise.all(
    tasks.map(async (task, index) => onResult(index, await outcome(task))),
  );
}

export const MULTISIG_CHECK_NAMES = [
  'Multisig comparison artifact is valid and secret-free',
  'MSIGUSD issuer is a 2-of-2 on Horizon (1 signature cannot claw back)',
  'Two signatures took 101 MSIGUSD (500 → 399 live balance)',
  'ClawCap refused 101 BONUSD on case #42 (recorded failed tx on Horizon)',
] as const;

/** Runs the four `pnpm verify:multisig` checks concurrently against Horizon testnet. */
export async function runMultisigChecks(
  onResult: (index: number, result: CheckOutcome) => void,
): Promise<void> {
  const tasks: (() => Promise<string>)[] = [
    async () => {
      const res = checkMultisigComparisonProof(multisigComparison);
      if (!res.valid) throw new Error(res.reason);
      return `1 sig → ${multisigComparison.oneSignature.result}; 2 sigs → 101 taken; ClawCap → ${multisigComparison.clawcapReference.error}`;
    },
    async () => {
      const res = checkTwoOfTwoIssuer(await horizonAccount(multisigComparison.issuerPublicKey));
      if (!res.valid) throw new Error(res.reason);
      const sameSigners = res.signers.every((key) => multisigComparison.signerPublicKeys.includes(key));
      if (!sameSigners) throw new Error('Signers differ from artifact');
      return 'master_weight = 0 · 2 signers (1+1) · med_threshold = 2';
    },
    async () => {
      const [tx, holder] = await Promise.all([
        horizonTransaction(multisigComparison.twoSignatures.txHash),
        horizonAccount(multisigComparison.holderPublicKey),
      ]);
      const state = evaluateMultisigTwoSigState(multisigComparison, tx, holder);
      if (!state.ok) throw new Error(state.reason);
      return `ledger ${state.ledger} · ${state.signatures} sigs · live balance 399 ${multisigComparison.assetCode}`;
    },
    async () => {
      const tx = await horizonTransaction(multisigComparison.clawcapReference.failedTxHash);
      if (tx.successful) throw new Error('ClawCap reference tx unexpectedly succeeded');
      return `ledger ${tx.ledger} · successful = false (${multisigComparison.clawcapReference.error})`;
    },
  ];

  await Promise.all(
    tasks.map(async (task, index) => onResult(index, await outcome(task))),
  );
}
