import { readFileSync } from 'node:fs';
import { Networks } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { normalizePaymentReference } from '../examples/payment-reference/payment-reference.js';
import { findPaymentCaseProblem, type PaymentCaseProof } from './lib/payment-case-core.js';

const proof = JSON.parse(readFileSync('deployments/payment-case.json', 'utf8')) as PaymentCaseProof;
const derived = normalizePaymentReference({
  networkPassphrase: Networks.TESTNET,
  ...proof.duplicatePayment,
}).caseIdHex;

describe('recorded duplicate payment', () => {
  it('tells one consistent story, with a case ID derived from the duplicate payment', () => {
    expect(findPaymentCaseProblem(proof, derived)).toBeNull();
  });

  it.each<[string, Partial<PaymentCaseProof>]>([
    ['a case ID chosen by hand', { caseIdHex: '0'.repeat(64) }],
    ['a final balance that does not add up', { balanceAfterStroops: '3000000000' }],
    ['a reused receipt', { secondTicket: { ...proof.secondTicket, failedTxHash: proof.recovery.txHash } }],
    ['a second request for a different amount', { secondRecovery: { ...proof.secondRecovery, amountStroops: '1' } }],
    ['another refusal reason than the contract gives', { secondRecovery: { ...proof.secondRecovery, errorCode: 8 as 11 } }],
    ['a recovery of an earned payment', { payments: [...proof.payments].reverse() }],
  ])('rejects %s', (_label, change) => {
    expect(findPaymentCaseProblem({ ...proof, ...change }, derived)).not.toBeNull();
  });
});
