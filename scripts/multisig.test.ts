import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkMultisigComparisonProof,
  checkTwoOfTwoIssuer,
  type MultisigComparisonProof,
} from './lib/multisig-core.js';
import type { HorizonAccountLike } from './lib/verify-core.js';

const ISSUER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SIGNER_A = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB422';
const SIGNER_B = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCUCN';
const HASH = 'a'.repeat(64);
const reasonOf = (res: { valid: boolean; reason?: string }) => res.reason ?? '';

const twoOfTwo = (overrides: Partial<HorizonAccountLike> = {}): HorizonAccountLike => ({
  id: ISSUER,
  thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 },
  signers: [
    { key: SIGNER_A, weight: 1 },
    { key: SIGNER_B, weight: 1 },
    { key: ISSUER, weight: 0 },
  ],
  ...overrides,
});

describe('checkTwoOfTwoIssuer', () => {
  it('accepts a master-disabled issuer where each of two signers is insufficient alone', () => {
    const res = checkTwoOfTwoIssuer(twoOfTwo());
    expect(res).toEqual({ valid: true, signers: [SIGNER_A, SIGNER_B] });
  });

  it('rejects an issuer whose master key can still sign', () => {
    const res = checkTwoOfTwoIssuer(
      twoOfTwo({ signers: [{ key: SIGNER_A, weight: 1 }, { key: SIGNER_B, weight: 1 }, { key: ISSUER, weight: 1 }] }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('master');
  });

  it('rejects a setup where one signature already meets the clawback (medium) threshold', () => {
    const res = checkTwoOfTwoIssuer(twoOfTwo({ thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 2 } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('one signer');
  });

  it('rejects a setup where both signatures together do not reach the threshold', () => {
    const res = checkTwoOfTwoIssuer(twoOfTwo({ thresholds: { low_threshold: 3, med_threshold: 3, high_threshold: 3 } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('both signers');
  });

  it('rejects anything other than exactly two active signers', () => {
    const res = checkTwoOfTwoIssuer(twoOfTwo({ signers: [{ key: SIGNER_A, weight: 2 }, { key: ISSUER, weight: 0 }] }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('exactly 2');
  });
});

const proof = (overrides: Partial<MultisigComparisonProof> = {}): MultisigComparisonProof => ({
  network: 'testnet',
  assetCode: 'MSIGUSD',
  issuerPublicKey: ISSUER,
  signerPublicKeys: [SIGNER_A, SIGNER_B],
  holderPublicKey: 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
  caseCapStroops: '1000000000',
  requestedStroops: '1010000000',
  balanceBeforeStroops: '5000000000',
  oneSignature: { result: 'tx_bad_auth', balanceAfterStroops: '5000000000' },
  twoSignatures: { txHash: HASH, ledger: 1, signatureCount: 2, balanceAfterStroops: '3990000000' },
  clawcapReference: { failedTxHash: 'b'.repeat(64), error: 'Error(Contract, #11)' },
  recordedAt: '2026-12-21T00:00:00.000Z',
  ...overrides,
});

describe('checkMultisigComparisonProof', () => {
  it('accepts: one signature refused, two signatures take 101 on a 100 case, ClawCap refuses 101', () => {
    expect(checkMultisigComparisonProof(proof())).toEqual({ valid: true });
  });

  it('rejects a proof where one signature was enough', () => {
    const res = checkMultisigComparisonProof(proof({ oneSignature: { result: 'success', balanceAfterStroops: '3990000000' } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('one signature');
  });

  it('rejects a proof where the single-signature attempt moved the balance', () => {
    const res = checkMultisigComparisonProof(proof({ oneSignature: { result: 'tx_bad_auth', balanceAfterStroops: '4990000000' } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('balance');
  });

  it('rejects a proof whose 2-of-2 transaction did not take more than the case cap', () => {
    const res = checkMultisigComparisonProof(proof({ requestedStroops: '1000000000', twoSignatures: { txHash: HASH, ledger: 1, signatureCount: 2, balanceAfterStroops: '4000000000' } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('cap');
  });

  it('rejects a 2-of-2 transaction that carried fewer than two signatures', () => {
    const res = checkMultisigComparisonProof(proof({ twoSignatures: { txHash: HASH, ledger: 1, signatureCount: 1, balanceAfterStroops: '3990000000' } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('two signatures');
  });

  it('rejects a missing ClawCap refusal reference', () => {
    const res = checkMultisigComparisonProof(proof({ clawcapReference: { failedTxHash: 'b'.repeat(64), error: 'Error(Contract, #3)' } }));
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('ClawCap');
  });

  it('rejects a proof that is not on testnet or that leaks a secret key', () => {
    expect(checkMultisigComparisonProof({ ...proof(), network: 'public' as 'testnet' }).valid).toBe(false);
    const leaky = proof({ assetCode: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4' });
    expect(reasonOf(checkMultisigComparisonProof(leaky))).toContain('secret');
  });
});

describe('recorded multisig comparison artifact', () => {
  it('is a valid, secret-free comparison against the recorded ClawCap 101 refusal', () => {
    const recorded = JSON.parse(readFileSync('deployments/multisig-comparison.json', 'utf8')) as MultisigComparisonProof;
    const clawcap = JSON.parse(readFileSync('deployments/testnet-proof.json', 'utf8')) as {
      failedTransactions: { typo: string };
    };
    expect(checkMultisigComparisonProof(recorded)).toEqual({ valid: true });
    expect(recorded.clawcapReference.failedTxHash).toBe(clawcap.failedTransactions.typo);
  });
});
