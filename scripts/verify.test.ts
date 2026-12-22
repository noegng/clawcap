import { describe, expect, it } from 'vitest';
import {
  assertNoSecretLeaks,
  checkBalanceTransition,
  checkIssuerLocked,
  decimalToStroops,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  findInvocationProblem,
  findSecretLeaks,
  getAssetBalanceStroops,
  hasContractErrorCode,
  type HorizonAccountLike,
} from './lib/verify-core.js';

const SAMPLE_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SAMPLE_CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const FAKE_SECRET_KEY = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';

describe('checkIssuerLocked', () => {
  it('returns locked=true when master_weight is 0 and signers list is empty', () => {
    const account: HorizonAccountLike = {
      thresholds: { master_weight: 0, low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      signers: [],
    };
    const res = checkIssuerLocked(account);
    expect(res.locked).toBe(true);
    expect(res.masterWeight).toBe(0);
    expect(res.activeSignersCount).toBe(0);
  });

  it('returns locked=true for real Horizon account shape with master signer weight 0', () => {
    const account: HorizonAccountLike = {
      id: SAMPLE_PUBLIC_KEY,
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      signers: [{ key: SAMPLE_PUBLIC_KEY, weight: 0, type: 'ed25519_public_key' }],
    };
    const res = checkIssuerLocked(account);
    expect(res.locked).toBe(true);
    expect(res.masterWeight).toBe(0);
    expect(res.activeSignersCount).toBe(0);
  });

  it('returns locked=false when thresholds.master_weight is non-zero', () => {
    const account: HorizonAccountLike = {
      thresholds: { master_weight: 1 },
      signers: [],
    };
    const res = checkIssuerLocked(account);
    expect(res.locked).toBe(false);
    expect(res.masterWeight).toBe(1);
    expect(res.reason).toContain('master_weight');
  });

  it('returns locked=false when a residual signer still has weight > 0', () => {
    const account: HorizonAccountLike = {
      id: SAMPLE_PUBLIC_KEY,
      thresholds: { master_weight: 0 },
      signers: [
        { key: SAMPLE_PUBLIC_KEY, weight: 0 },
        { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB422', weight: 1 },
      ],
    };
    const res = checkIssuerLocked(account);
    expect(res.locked).toBe(false);
    expect(res.activeSignersCount).toBe(1);
    expect(res.reason).toContain('active signers');
  });
});

describe('extractContractErrorCode & hasContractErrorCode', () => {
  it('extracts error code #11 from a Soroban RPC simulation error object', () => {
    const simResponse = {
      id: '1',
      error:
        'HostError: Error(Contract, #11)\nEvent log (newest first):\n   0: [Diagnostic Event] ...',
    };
    expect(extractContractErrorCode(simResponse)).toBe(11);
    expect(hasContractErrorCode(simResponse, EXCEEDS_CASE_CAP_ERROR_CODE)).toBe(true);
    expect(hasContractErrorCode(simResponse, 7)).toBe(false);
  });

  it('extracts error code from plain strings and Error-like objects', () => {
    expect(extractContractErrorCode('Error(Contract, #11)')).toBe(11);
    expect(extractContractErrorCode({ message: 'HostError: Error(Contract, #8)' })).toBe(8);
  });

  it('returns null when no contract error code is present', () => {
    expect(extractContractErrorCode({ error: 'tx_bad_auth' })).toBeNull();
    expect(extractContractErrorCode({})).toBeNull();
    expect(extractContractErrorCode(null)).toBeNull();
    expect(hasContractErrorCode({ error: 'HostError: Error(Auth, InvalidAction)' }, 11)).toBe(
      false,
    );
  });
});

describe('balance verification helpers', () => {
  it('converts Stellar decimal strings to exact stroops', () => {
    expect(decimalToStroops('500')).toBe(5_000_000_000n);
    expect(decimalToStroops('400.0000000')).toBe(4_000_000_000n);
    expect(decimalToStroops('0.0000001')).toBe(1n);
    expect(() => decimalToStroops('-10')).toThrow();
    expect(() => decimalToStroops('1.12345678')).toThrow();
  });

  it('validates 500 -> 400 BONUSD transition for a 100 BONUSD clawback', () => {
    const res = checkBalanceTransition('5000000000', '4000000000', '1000000000');
    expect(res.valid).toBe(true);
    expect(res.deltaStroops).toBe(1_000_000_000n);
  });

  it('rejects mismatched balance transitions', () => {
    const tooMuch = checkBalanceTransition('5000000000', '3990000000', '1000000000');
    expect(tooMuch.valid).toBe(false);
    expect(tooMuch.reason).toContain('does not match');

    const zeroClawback = checkBalanceTransition('5000000000', '5000000000', '0');
    expect(zeroClawback.valid).toBe(false);
  });

  it('reads BONUSD balance in stroops from a Horizon account', () => {
    const account: HorizonAccountLike = {
      thresholds: {},
      signers: [],
      balances: [
        { asset_type: 'native', balance: '9999.9999900' },
        {
          asset_type: 'credit_alphanum12',
          asset_code: 'BONUSD',
          asset_issuer: SAMPLE_PUBLIC_KEY,
          balance: '400.0000000',
        },
      ],
    };
    expect(getAssetBalanceStroops(account, 'BONUSD', SAMPLE_PUBLIC_KEY)).toBe(4_000_000_000n);
    expect(getAssetBalanceStroops(account, 'OTHER', SAMPLE_PUBLIC_KEY)).toBeNull();
  });
});

describe('secret leak detection', () => {
  it('allows public keys, contract IDs, tx hashes, and normal proof payloads', () => {
    const cleanPayload = {
      network: 'testnet',
      issuerPublicKey: SAMPLE_PUBLIC_KEY,
      sacContractId: SAMPLE_CONTRACT_ID,
      clawcapContractId: SAMPLE_CONTRACT_ID,
      caseIdHex: 'a'.repeat(64),
      reject101Error: 'Error(Contract, #11)',
    };
    expect(findSecretLeaks(cleanPayload)).toEqual([]);
    expect(() => assertNoSecretLeaks(cleanPayload)).not.toThrow();
  });

  it('detects 56-character Stellar secret keys in nested values, arrays, strings, and keys', () => {
    const leakyPayload = {
      issuerPublicKey: SAMPLE_PUBLIC_KEY,
      nested: {
        secret: FAKE_SECRET_KEY,
        logs: [`oops leaked ${FAKE_SECRET_KEY} inside log`],
      },
      [FAKE_SECRET_KEY]: 'bad-key',
    };
    const leaks = findSecretLeaks(leakyPayload);
    expect(leaks).toEqual([
      '$.nested.secret',
      '$.nested.logs[0]',
      '$.<key>',
    ]);
    expect(() => assertNoSecretLeaks(leakyPayload, 'testnet.json')).toThrow(
      /detected Stellar secret key\(s\) in testnet\.json/,
    );
  });

  it('validates side-by-side baseline 500 -> 399 UNCAPUSD transition for a 101 clawback', () => {
    const res = checkBalanceTransition('5000000000', 3_990_000_000n, 1_010_000_000n);
    expect(res.valid).toBe(true);
    expect(res.deltaStroops).toBe(1_010_000_000n);
  });
});

describe('incomplete Horizon answers', () => {
  it('does not call an issuer locked when the master weight is missing', () => {
    const result = checkIssuerLocked({ thresholds: {}, signers: [] });
    expect(result.locked).toBe(false);
    expect(result.reason).toMatch(/did not report/);
  });
});

describe('findInvocationProblem', () => {
  const clawback = { assetCode: 'BONUSD', assetIssuer: 'ISSUER', from: 'KOFI', amountStroops: 1_000_000_000n };
  const expected = { source: 'FINANCE', call: ['contract', 'execute_clawback', 'case', '100'], successful: true, clawback };
  const receipt = {
    type: 'invoke_host_function',
    transaction_successful: true,
    source_account: 'FINANCE',
    parameters: expected.call.map((value) => ({ value })),
    asset_balance_changes: [
      { type: 'clawback', asset_code: 'BONUSD', asset_issuer: 'ISSUER', from: 'KOFI', amount: '100.0000000' },
    ],
  };

  it('accepts the recorded recovery', () => {
    expect(findInvocationProblem([receipt], expected)).toBeNull();
  });

  it.each([
    ['another function', { parameters: [{ value: 'contract' }, { value: 'open_case' }, { value: 'case' }, { value: '100' }] }],
    ['another case', { parameters: ['contract', 'execute_clawback', 'other', '100'].map((value) => ({ value })) }],
    ['missing arguments', { parameters: null }],
    ['another sender', { source_account: 'SUPPORT' }],
    ['a failed transaction', { transaction_successful: false }],
    ['a payment', { type: 'payment' }],
    ['no balance change', { asset_balance_changes: null }],
    ['another holder', { asset_balance_changes: [{ ...receipt.asset_balance_changes[0]!, from: 'AMA' }] }],
    ['another amount', { asset_balance_changes: [{ ...receipt.asset_balance_changes[0]!, amount: '101.0000000' }] }],
  ])('rejects %s', (_label, change) => {
    expect(findInvocationProblem([{ ...receipt, ...change }], expected)).not.toBeNull();
  });

  it('rejects a refusal receipt that actually succeeded or moved a balance', () => {
    const refusal = { ...expected, successful: false, clawback: undefined };
    expect(findInvocationProblem([receipt], refusal)).not.toBeNull();
    expect(findInvocationProblem([{ ...receipt, transaction_successful: false }], refusal)).not.toBeNull();
    expect(
      findInvocationProblem([{ ...receipt, transaction_successful: false, asset_balance_changes: null }], refusal),
    ).toBeNull();
  });
});
