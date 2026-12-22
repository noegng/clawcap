import { describe, expect, it } from 'vitest';
import type { MultisigComparisonProof } from '../../scripts/lib/multisig-core';
import type { HorizonAccountLike } from '../../scripts/lib/verify-core';
import {
  buildStoryWitnessFacts,
  evaluateMultisigTwoSigState,
} from './multisig-view';

const ISSUER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const HOLDER = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
const SIGNER_A = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB422';
const SIGNER_B = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCUCN';
const MSIG_TX = '9'.repeat(64);
const CLAWCAP_TX = 'd'.repeat(64);

const witness: MultisigComparisonProof = {
  network: 'testnet',
  assetCode: 'MSIGUSD',
  issuerPublicKey: ISSUER,
  signerPublicKeys: [SIGNER_A, SIGNER_B],
  holderPublicKey: HOLDER,
  caseCapStroops: '1000000000',
  requestedStroops: '1010000000',
  balanceBeforeStroops: '5000000000',
  oneSignature: { result: 'tx_bad_auth', balanceAfterStroops: '5000000000' },
  twoSignatures: { txHash: MSIG_TX, ledger: 6369282, signatureCount: 2, balanceAfterStroops: '3990000000' },
  clawcapReference: { failedTxHash: CLAWCAP_TX, error: 'Error(Contract, #11)' },
  recordedAt: '2026-12-21T16:21:08.213Z',
};

const holderAccount = (balance: string): HorizonAccountLike => ({
  id: HOLDER,
  thresholds: {},
  signers: [],
  balances: [
    {
      asset_type: 'credit_alphanum12',
      asset_code: 'MSIGUSD',
      asset_issuer: ISSUER,
      balance,
    },
  ],
});

describe('evaluateMultisigTwoSigState', () => {
  it('passes when the 2-of-2 tx succeeded with >=2 signatures and holder balance is 399 MSIGUSD', () => {
    const res = evaluateMultisigTwoSigState(
      witness,
      { hash: MSIG_TX, successful: true, ledger: 6369282, created_at: '2026-12-21T16:21:00Z', signatures: ['a', 'b'] },
      holderAccount('399.0000000'),
    );
    expect(res).toEqual({
      ok: true,
      ledger: 6369282,
      signatures: 2,
      liveBalanceStroops: 3_990_000_000n,
    });
  });

  it('fails if the transaction was unsuccessful or had fewer than 2 signatures', () => {
    const failedTx = evaluateMultisigTwoSigState(
      witness,
      { hash: MSIG_TX, successful: false, ledger: 6369282, created_at: '2026-12-21T16:21:00Z', signatures: ['a', 'b'] },
      holderAccount('399.0000000'),
    );
    expect(failedTx.ok).toBe(false);

    const oneSig = evaluateMultisigTwoSigState(
      witness,
      { hash: MSIG_TX, successful: true, ledger: 6369282, created_at: '2026-12-21T16:21:00Z', signatures: ['a'] },
      holderAccount('399.0000000'),
    );
    expect(oneSig.ok).toBe(false);
  });

  it('fails if live holder balance does not match 399 MSIGUSD', () => {
    const wrongBalance = evaluateMultisigTwoSigState(
      witness,
      { hash: MSIG_TX, successful: true, ledger: 6369282, created_at: '2026-12-21T16:21:00Z', signatures: ['a', 'b'] },
      holderAccount('400.0000000'),
    );
    expect(wrongBalance.ok).toBe(false);
  });
});

describe('buildStoryWitnessFacts', () => {
  it('distinguishes assets, states, and simulations for the typo (101) comparison', () => {
    const rows = buildStoryWitnessFacts('typo', witness, {
      outcome: 'blocked',
      assetCode: 'BONUSD',
      failedTxHash: CLAWCAP_TX,
      simSummary: 'Error(Contract, #11) ExceedsCaseCap · ledger 6370000',
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]!.badge).toMatch(/Live simulation/i);
    expect(rows[0]!.detail).toMatch(/BONUSD/);
    expect(rows[0]!.detail).toMatch(/post-recovery/i);

    expect(rows[1]!.badge).toMatch(/Recorded on-chain/i);
    expect(rows[1]!.detail).toMatch(/BONUSD/);
    expect(rows[1]!.detail).toMatch(/pre-recovery/i);
    expect(rows[1]!.link?.href).toContain(CLAWCAP_TX);

    expect(rows[2]!.badge).toMatch(/2-of-2 witness/i);
    expect(rows[2]!.detail).toMatch(/MSIGUSD/);
    expect(rows[2]!.detail).toMatch(/500 → 399/);
    expect(rows[2]!.link?.href).toContain(MSIG_TX);
  });

  it('distinguishes pre-recovery (drain) and post-recovery (replay) recorded refusals', () => {
    const drain = buildStoryWitnessFacts('drain', witness, {
      outcome: 'blocked',
      assetCode: 'BONUSD',
      failedTxHash: '6'.repeat(64),
      simSummary: 'Error(Contract, #11)',
    });
    expect(drain[1]!.detail).toMatch(/pre-recovery/i);

    const replay = buildStoryWitnessFacts('replay', witness, {
      outcome: 'blocked',
      assetCode: 'BONUSD',
      failedTxHash: 'e'.repeat(64),
      simSummary: 'Error(Contract, #11)',
    });
    expect(replay[1]!.detail).toMatch(/post-recovery/i);
  });

  it('shows the live simulation as a success only when testnet refused', () => {
    const tone = (outcome: 'blocked' | 'allowed' | 'network' | 'inconclusive') =>
      buildStoryWitnessFacts('drain', witness, { outcome, assetCode: 'PAYUSD', failedTxHash: '6'.repeat(64), simSummary: 'RPC unreachable (timeout)' })[0]!.tone;
    expect(tone('blocked')).toBe('good');
    expect(tone('allowed')).toBe('bad');
    expect(tone('network')).toBe('neutral');
    expect(tone('inconclusive')).toBe('neutral');
  });
});
