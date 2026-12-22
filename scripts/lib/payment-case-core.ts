import { CASE_ALREADY_EXISTS_ERROR_CODE, EXCEEDS_CASE_CAP_ERROR_CODE, findSecretLeaks } from './verify-core.js';

/** Public record of one mistaken payment, reported twice, recovered once. Amounts are in stroops. */
export interface PaymentCaseProof {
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
  maxCaseCap: string;
  maxWindowCap: string;
  windowLedgers: number;
  /** 300 + 100 of earned pay, then the same 100 sent again by mistake. */
  payments: { txHash: string; amountStroops: string }[];
  duplicatePayment: { txHash: string; operationIndex: number };
  /** Derived from the duplicate payment by examples/payment-reference. */
  caseIdHex: string;
  openCase: { txHash: string; expiryLedger: number };
  /** Both officers signed for the whole balance before the recovery. */
  wholeBalance: { failedTxHash: string; amountStroops: string; errorCode: 11 };
  recovery: { txHash: string; amountStroops: string };
  /** Both officers signed the same 100 again on the spent case. */
  secondRecovery: { failedTxHash: string; amountStroops: string; errorCode: 11 };
  /** A second ticket for the same payment, signed by Support. */
  secondTicket: { failedTxHash: string; errorCode: 6 };
  balanceAfterStroops: string;
  recordedAt: string;
}

const HEX_64 = /^[a-f0-9]{64}$/;

/** Returns why the record contradicts its own story, or null when it is consistent. */
export function findPaymentCaseProblem(p: PaymentCaseProof, derivedCaseIdHex: string): string | null {
  const leaks = findSecretLeaks(p);
  if (leaks.length > 0) return `secret key found at ${leaks.join(', ')}`;
  const hashes = [
    ...p.payments.map((payment) => payment.txHash),
    p.openCase.txHash,
    p.wholeBalance.failedTxHash,
    p.recovery.txHash,
    p.secondRecovery.failedTxHash,
    p.secondTicket.failedTxHash,
  ];
  if (hashes.some((hash) => !HEX_64.test(hash)) || new Set(hashes).size !== hashes.length) {
    return 'transaction hashes must be valid and distinct';
  }
  if (p.payments.at(-1)?.txHash !== p.duplicatePayment.txHash) return 'the last payment must be the duplicate';
  if (p.caseIdHex !== derivedCaseIdHex) return 'case ID is not derived from the duplicate payment';

  if (
    p.wholeBalance.errorCode !== EXCEEDS_CASE_CAP_ERROR_CODE ||
    p.secondRecovery.errorCode !== EXCEEDS_CASE_CAP_ERROR_CODE ||
    p.secondTicket.errorCode !== CASE_ALREADY_EXISTS_ERROR_CODE
  ) {
    return 'a recorded refusal reason is not the one the contract gives';
  }

  const paid = p.payments.reduce((sum, payment) => sum + BigInt(payment.amountStroops), 0n);
  if (BigInt(p.wholeBalance.amountStroops) !== paid) return 'the whole-balance request must equal what was paid';
  const recovered = BigInt(p.recovery.amountStroops);
  if (recovered !== BigInt(p.payments.at(-1)!.amountStroops)) return 'the recovery must equal the duplicate payment';
  if (BigInt(p.secondRecovery.amountStroops) !== recovered) return 'the second request must repeat the first';
  if (paid - recovered !== BigInt(p.balanceAfterStroops)) return 'the final balance does not add up';
  return null;
}
