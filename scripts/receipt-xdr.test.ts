import { readFileSync } from 'node:fs';
import { Networks } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { hasValidAuthorization, isContractRefusal } from './lib/receipt-xdr.js';

const load = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const { refused, accepted } = load('scripts/fixtures/clawback-receipts.json');
const { executorAPublicKey, executorBPublicKey } = load('deployments/payment-case.json');

describe('raw receipts', () => {
  it('tells a refusal by the contract from a success and from a call that ran out of resources', () => {
    expect(isContractRefusal(refused.result_xdr)).toBe(true);
    expect(isContractRefusal(accepted.result_xdr)).toBe(false);
    // Same result with the operation code changed from -2 (trapped) to -3 (resource limit exceeded).
    const outOfResources = Buffer.from(refused.result_xdr, 'base64');
    outOfResources.writeInt32BE(-3, outOfResources.length - 8);
    expect(isContractRefusal(outOfResources.toString('base64'))).toBe(false);
  });

  it('finds the second officer’s signature on both the accepted and the refused recovery', () => {
    expect(hasValidAuthorization(accepted.envelope_xdr, executorBPublicKey, Networks.TESTNET)).toBe(true);
    expect(hasValidAuthorization(refused.envelope_xdr, executorBPublicKey, Networks.TESTNET)).toBe(true);
  });

  it('does not accept a missing, foreign or altered signature', () => {
    // Officer A sends the transaction, so there is no separate signed entry for that account.
    expect(hasValidAuthorization(refused.envelope_xdr, executorAPublicKey, Networks.TESTNET)).toBe(false);
    expect(hasValidAuthorization(refused.envelope_xdr, executorBPublicKey, Networks.PUBLIC)).toBe(false);
    const altered = Buffer.from(refused.envelope_xdr, 'base64');
    const start = altered.indexOf(Buffer.from('signature')) + 'signature'.length + 3 + 8;
    altered[start] = altered[start]! ^ 1;
    expect(hasValidAuthorization(altered.toString('base64'), executorBPublicKey, Networks.TESTNET)).toBe(false);
  });
});
