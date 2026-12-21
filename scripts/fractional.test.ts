import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';

const PUB = (ch: string) => `G${ch.repeat(55)}`;
const CONTRACT = (ch: string) => `C${ch.repeat(55)}`;
const HEX = (ch: string) => ch.repeat(64);
const reasonOf = (res: { valid: boolean; reason?: string }) => res.reason ?? '';

const sampleProof = (
  overrides: Partial<FractionalCorrectionProof> = {},
): FractionalCorrectionProof => ({
  network: 'testnet',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  assetCode: 'FRACUSD',
  issuerPublicKey: PUB('A'),
  sacContractId: CONTRACT('A'),
  clawcapContractId: CONTRACT('B'),
  openerPublicKey: PUB('B'),
  executorAPublicKey: PUB('C'),
  executorBPublicKey: PUB('D'),
  holderPublicKey: PUB('E'),
  caseIdHex: HEX('1'),
  caseCapStroops: '1000000000', // 100
  balanceBeforeStroops: '5000000000', // 500
  openCase: {
    txHash: HEX('a'),
    ledger: 6400000,
    expiryLedger: 7000000,
  },
  firstClawback: {
    amountStroops: '600000000', // 60
    txHash: HEX('b'),
    ledger: 6400001,
    balanceAfterStroops: '4400000000', // 440
    usedAfterStroops: '600000000', // 60
  },
  secondClawbackAttempt: {
    amountStroops: '600000000', // 60
    failedTxHash: HEX('c'),
    ledger: 6400002,
    error: 'Error(Contract, #11)',
    balanceAfterStroops: '4400000000', // 440 (unchanged)
    usedAfterStroops: '600000000', // 60 (unchanged)
  },
  recordedAt: '2026-12-21T20:00:00.000Z',
  ...overrides,
});

describe('checkFractionalCorrectionProof', () => {
  it('accepts a valid 60 accepted + 60 refused cumulative proof on cap 100', () => {
    expect(checkFractionalCorrectionProof(sampleProof())).toEqual({ valid: true });
  });

  it('rejects a proof that is not on testnet or leaks a secret key', () => {
    expect(
      checkFractionalCorrectionProof({ ...sampleProof(), network: 'public' as 'testnet' }).valid,
    ).toBe(false);
    const leaky = sampleProof({
      assetCode: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    });
    expect(reasonOf(checkFractionalCorrectionProof(leaky))).toContain('secret');
  });

  it('rejects when first clawback is not strictly below the cap (not fractional)', () => {
    const res = checkFractionalCorrectionProof(
      sampleProof({
        firstClawback: {
          amountStroops: '1000000000',
          txHash: HEX('b'),
          ledger: 6400001,
          balanceAfterStroops: '4000000000',
          usedAfterStroops: '1000000000',
        },
        secondClawbackAttempt: {
          amountStroops: '600000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '4000000000',
          usedAfterStroops: '1000000000',
        },
      }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('strictly below');
  });

  it('rejects when cumulative sum does not exceed the case cap', () => {
    const res = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '400000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '4400000000',
          usedAfterStroops: '600000000',
        },
      }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('exceed');
  });

  it('rejects when the second attempt exceeds the cap on its own', () => {
    const res = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '1010000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '4400000000',
          usedAfterStroops: '600000000',
        },
      }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('alone');
  });

  it('rejects when the second attempt moved the balance or changed used', () => {
    const movedBalance = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '600000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '3800000000',
          usedAfterStroops: '600000000',
        },
      }),
    );
    expect(movedBalance.valid).toBe(false);
    expect(reasonOf(movedBalance)).toContain('balance');

    const movedUsed = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '600000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '4400000000',
          usedAfterStroops: '1200000000',
        },
      }),
    );
    expect(movedUsed.valid).toBe(false);
    expect(reasonOf(movedUsed)).toContain('used');
  });

  it('rejects when second attempt error is not ExceedsCaseCap (#11)', () => {
    const res = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '600000000',
          failedTxHash: HEX('c'),
          ledger: 6400002,
          error: 'Error(Contract, #8)',
          balanceAfterStroops: '4400000000',
          usedAfterStroops: '600000000',
        },
      }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('#11');
  });

  it('rejects missing or duplicate transaction hashes', () => {
    const res = checkFractionalCorrectionProof(
      sampleProof({
        secondClawbackAttempt: {
          amountStroops: '600000000',
          failedTxHash: HEX('b'), // same as firstClawback.txHash
          ledger: 6400002,
          error: 'Error(Contract, #11)',
          balanceAfterStroops: '4400000000',
          usedAfterStroops: '600000000',
        },
      }),
    );
    expect(res.valid).toBe(false);
    expect(reasonOf(res)).toContain('distinct');
  });
});

describe('checkFractionalLiveCase', () => {
  it('passes when live case matches cap=100 and used=60', () => {
    expect(
      checkFractionalLiveCase(sampleProof(), {
        cap: 1_000_000_000n,
        used: 600_000_000n,
      }),
    ).toEqual({ valid: true });
  });

  it('fails when live case cap or used diverges', () => {
    expect(
      checkFractionalLiveCase(sampleProof(), {
        cap: 1_000_000_000n,
        used: 1_000_000_000n,
      }).valid,
    ).toBe(false);
    expect(
      checkFractionalLiveCase(sampleProof(), {
        cap: 2_000_000_000n,
        used: 600_000_000n,
      }).valid,
    ).toBe(false);
  });
});

describe('recorded fractional correction artifact', () => {
  it('is a valid, secret-free cumulative witness on a disposable contract distinct from testnet.json', () => {
    const recorded = JSON.parse(
      readFileSync('deployments/fractional-correction.json', 'utf8'),
    ) as FractionalCorrectionProof;
    const primary = JSON.parse(readFileSync('deployments/testnet.json', 'utf8')) as {
      clawcapContractId: string;
      issuerPublicKey: string;
    };
    expect(checkFractionalCorrectionProof(recorded)).toEqual({ valid: true });
    expect(recorded.clawcapContractId).not.toBe(primary.clawcapContractId);
    expect(recorded.issuerPublicKey).not.toBe(primary.issuerPublicKey);
  });
});
