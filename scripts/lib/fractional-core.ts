import {
  checkBalanceTransition,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  findSecretLeaks,
} from './verify-core.js';

/** Public record of the cumulative fractional-cap witness (60 accepted, second 60 refused on cap 100). */
export interface FractionalCorrectionProof {
  network: 'testnet';
  horizonUrl: string;
  rpcUrl: string;
  assetCode: string;
  issuerPublicKey: string;
  sacContractId: string;
  clawcapContractId: string;
  openerPublicKey: string;
  executorAPublicKey: string;
  executorBPublicKey: string;
  holderPublicKey: string;
  caseIdHex: string;
  caseCapStroops: string;
  balanceBeforeStroops: string;
  openCase: {
    txHash: string;
    ledger: number;
    expiryLedger: number;
  };
  firstClawback: {
    amountStroops: string;
    txHash: string;
    ledger: number;
    balanceAfterStroops: string;
    usedAfterStroops: string;
  };
  secondClawbackAttempt: {
    amountStroops: string;
    failedTxHash: string;
    ledger: number;
    error: string;
    balanceAfterStroops: string;
    usedAfterStroops: string;
  };
  recordedAt: string;
}

export type FractionalCheckResult = { valid: true } | { valid: false; reason: string };

const HEX_64 = /^[a-f0-9]{64}$/;

export function checkFractionalCorrectionProof(
  p: FractionalCorrectionProof,
): FractionalCheckResult {
  const fail = (reason: string): FractionalCheckResult => ({ valid: false, reason });

  const leaks = findSecretLeaks(p);
  if (leaks.length > 0) return fail(`secret key found at ${leaks.join(', ')}`);
  if (p.network !== 'testnet') return fail('fractional correction witness must run on testnet only');

  if (!HEX_64.test(p.caseIdHex)) return fail('invalid caseIdHex');
  const hashes = [p.openCase.txHash, p.firstClawback.txHash, p.secondClawbackAttempt.failedTxHash];
  if (hashes.some((h) => !HEX_64.test(h))) return fail('invalid transaction hash format');
  if (new Set(hashes).size !== hashes.length) {
    return fail('openCase, firstClawback, and secondClawbackAttempt must have distinct tx hashes');
  }

  const cap = BigInt(p.caseCapStroops);
  const before = BigInt(p.balanceBeforeStroops);
  const firstAmount = BigInt(p.firstClawback.amountStroops);
  const secondAmount = BigInt(p.secondClawbackAttempt.amountStroops);

  if (cap <= 0n || firstAmount <= 0n || secondAmount <= 0n) {
    return fail('cap and clawback amounts must be positive');
  }
  if (firstAmount >= cap) {
    return fail(`first clawback ${firstAmount} must be strictly below case cap ${cap}`);
  }
  if (secondAmount > cap) {
    return fail(`second clawback ${secondAmount} must stay within cap ${cap} alone to test cumulative enforcement`);
  }
  if (firstAmount + secondAmount <= cap) {
    return fail(`cumulative sum ${firstAmount + secondAmount} must exceed case cap ${cap}`);
  }

  const firstTransition = checkBalanceTransition(
    before,
    p.firstClawback.balanceAfterStroops,
    firstAmount,
  );
  if (!firstTransition.valid) {
    return fail(`first clawback balance mismatch: ${firstTransition.reason}`);
  }
  if (BigInt(p.firstClawback.usedAfterStroops) !== firstAmount) {
    return fail(`first clawback usedAfterStroops must equal ${firstAmount}`);
  }

  if (
    BigInt(p.secondClawbackAttempt.balanceAfterStroops) !==
    BigInt(p.firstClawback.balanceAfterStroops)
  ) {
    return fail('second clawback attempt must not change the holder balance');
  }
  if (BigInt(p.secondClawbackAttempt.usedAfterStroops) !== firstAmount) {
    return fail('second clawback attempt must not change cumulative used amount');
  }
  if (extractContractErrorCode(p.secondClawbackAttempt.error) !== EXCEEDS_CASE_CAP_ERROR_CODE) {
    return fail('second clawback attempt must fail with Error(Contract, #11) [ExceedsCaseCap]');
  }

  return { valid: true };
}

export function checkFractionalLiveCase(
  proof: FractionalCorrectionProof,
  liveCase: { cap: bigint; used: bigint },
): FractionalCheckResult {
  const expectedCap = BigInt(proof.caseCapStroops);
  const expectedUsed = BigInt(proof.firstClawback.amountStroops);
  const secondAmount = BigInt(proof.secondClawbackAttempt.amountStroops);

  if (liveCase.cap !== expectedCap) {
    return { valid: false, reason: `expected live case cap ${expectedCap}, got ${liveCase.cap}` };
  }
  if (liveCase.used !== expectedUsed) {
    return {
      valid: false,
      reason: `expected live case used ${expectedUsed}, got ${liveCase.used}`,
    };
  }
  if (liveCase.used + secondAmount <= liveCase.cap) {
    return {
      valid: false,
      reason: `live used (${liveCase.used}) + second attempt (${secondAmount}) does not exceed cap (${liveCase.cap})`,
    };
  }
  return { valid: true };
}
