import { EXCEEDS_CASE_CAP_ERROR_CODE, extractContractErrorCode, findSecretLeaks, type HorizonAccountLike } from './verify-core.js';

/** Public record of the plain 2-of-2 multisig witness. Amounts are in stroops. */
export interface MultisigComparisonProof {
  network: 'testnet';
  assetCode: string;
  issuerPublicKey: string;
  signerPublicKeys: [string, string];
  holderPublicKey: string;
  caseCapStroops: string;
  requestedStroops: string;
  balanceBeforeStroops: string;
  oneSignature: { result: string; balanceAfterStroops: string };
  twoSignatures: { txHash: string; ledger: number; signatureCount: number; balanceAfterStroops: string };
  clawcapReference: { failedTxHash: string; error: string };
  recordedAt: string;
}

export type CheckResult = { valid: true } | { valid: false; reason: string };

/**
 * A Classic issuer is a true 2-of-2 for clawback (a medium-threshold operation) when its
 * master key is disabled, exactly two signers are active, neither reaches the medium
 * threshold alone, and both together do.
 */
export function checkTwoOfTwoIssuer(
  account: HorizonAccountLike,
): { valid: true; signers: [string, string] } | { valid: false; reason: string } {
  const id = account.id ?? account.account_id;
  const master = account.signers.find((s) => s.key === id)?.weight ?? account.thresholds.master_weight;
  if (master !== 0) return { valid: false, reason: `master key weight is ${master ?? 'not reported'}` };

  const active = account.signers.filter((s) => s.key !== id && s.weight > 0);
  const [a, b] = active;
  if (active.length !== 2 || !a || !b) {
    return { valid: false, reason: `expected exactly 2 active signers, found ${active.length}` };
  }
  const threshold = account.thresholds.med_threshold ?? 0;
  if (Math.max(a.weight, b.weight) >= threshold) {
    return { valid: false, reason: `one signer alone reaches the medium threshold ${threshold}` };
  }
  if (a.weight + b.weight < threshold) {
    return { valid: false, reason: `both signers together stay below the medium threshold ${threshold}` };
  }
  return { valid: true, signers: [a.key, b.key] };
}

const HASH = /^[a-f0-9]{64}$/;

export function checkMultisigComparisonProof(p: MultisigComparisonProof): CheckResult {
  const fail = (reason: string): CheckResult => ({ valid: false, reason });
  const leaks = findSecretLeaks(p);
  if (leaks.length > 0) return fail(`secret key found at ${leaks.join(', ')}`);
  if (p.network !== 'testnet') return fail('the witness must run on testnet only');

  const cap = BigInt(p.caseCapStroops);
  const requested = BigInt(p.requestedStroops);
  const before = BigInt(p.balanceBeforeStroops);
  if (requested <= cap) return fail(`requested ${requested} must exceed the case cap ${cap}`);

  if (p.oneSignature.result !== 'tx_bad_auth') {
    return fail(`one signature must be refused with tx_bad_auth, got ${p.oneSignature.result}`);
  }
  if (BigInt(p.oneSignature.balanceAfterStroops) !== before) {
    return fail('the single-signature attempt changed the balance');
  }

  const two = p.twoSignatures;
  if (!HASH.test(two.txHash)) return fail('missing 2-of-2 transaction hash');
  if (two.signatureCount < 2) return fail('the 2-of-2 transaction needs two signatures');
  if (before - BigInt(two.balanceAfterStroops) !== requested) {
    return fail(`the 2-of-2 clawback must remove ${requested}, above the case cap`);
  }

  const ref = p.clawcapReference;
  if (!HASH.test(ref.failedTxHash) || extractContractErrorCode(ref.error) !== EXCEEDS_CASE_CAP_ERROR_CODE) {
    return fail('missing ClawCap refusal reference with Error(Contract, #11)');
  }
  return { valid: true };
}
