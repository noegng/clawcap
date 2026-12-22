import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BATCH_TX_HASH,
  BONUSD_ASSET,
  createFixtureLookup,
  FAILED_TX_HASH,
  KOFI_HOLDER,
  MAINNET_PASSPHRASE,
  OTHER_HOLDER,
  PUBLIC_BONUSD_PAYMENT_OP_ID,
  PUBLIC_BONUSD_PAYMENT_TX_HASH,
  PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
  PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
  SECOND_PAYMENT_TX_HASH,
  TESTNET_PASSPHRASE,
} from './fixtures.js';
import { createHorizonLookup } from './horizon-lookup.js';
import {
  decimalToStroops,
  normalizePaymentReference,
  PaymentCaseRegistry,
  verifyPaymentOperation,
} from './payment-reference.js';

const HUNDRED_BONUSD = 1_000_000_000n;
const FOUR_HUNDRED_BONUSD = 4_000_000_000n;
const FIVE_HUNDRED_ONE_BONUSD = 5_010_000_000n;

describe('normalizePaymentReference', () => {
  it('normalizes txHash case and derives a deterministic 32-byte caseIdHex', () => {
    const lower = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH.toLowerCase(),
      operationIndex: 0,
    });
    const upper = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH.toUpperCase(),
      operationIndex: 0,
    });

    expect(lower.canonicalKey).toBe(upper.canonicalKey);
    expect(lower.caseIdHex).toBe(upper.caseIdHex);
    expect(lower.caseIdHex).toMatch(/^[0-9a-f]{64}$/);
    expect(lower.txHash).toBe(PUBLIC_BONUSD_PAYMENT_TX_HASH.toLowerCase());
  });

  it('distinguishes network, txHash, and operationIndex', () => {
    const base = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: BATCH_TX_HASH,
      operationIndex: 0,
    });
    const sameTxNextOp = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: BATCH_TX_HASH,
      operationIndex: 1,
    });
    const otherTx = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: SECOND_PAYMENT_TX_HASH,
      operationIndex: 0,
    });
    const otherNetwork = normalizePaymentReference({
      networkPassphrase: MAINNET_PASSPHRASE,
      txHash: BATCH_TX_HASH,
      operationIndex: 0,
    });

    expect(base.canonicalKey).not.toBe(sameTxNextOp.canonicalKey);
    expect(base.caseIdHex).not.toBe(sameTxNextOp.caseIdHex);
    expect(base.canonicalKey).not.toBe(otherTx.canonicalKey);
    expect(base.canonicalKey).not.toBe(otherNetwork.canonicalKey);
  });

  it('rejects malformed network, txHash, or operationIndex', () => {
    expect(() =>
      normalizePaymentReference({
        networkPassphrase: '   ',
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      }),
    ).toThrow(/networkPassphrase/i);

    expect(() =>
      normalizePaymentReference({
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: 'not-a-64-hex-hash',
        operationIndex: 0,
      }),
    ).toThrow(/txHash/i);

    expect(() =>
      normalizePaymentReference({
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: -1,
      }),
    ).toThrow(/operationIndex/i);

    expect(() =>
      normalizePaymentReference({
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 1.5,
      }),
    ).toThrow(/operationIndex/i);
  });
});

describe('decimalToStroops', () => {
  it('parses exact Stellar decimal amounts and rejects invalid values', () => {
    expect(decimalToStroops('500.0000000')).toBe(5_000_000_000n);
    expect(decimalToStroops('100')).toBe(1_000_000_000n);
    expect(decimalToStroops('0.0000001')).toBe(1n);
    expect(decimalToStroops('-1')).toBeNull();
    expect(decimalToStroops('1.00000001')).toBeNull();
    expect(decimalToStroops('abc')).toBeNull();
  });
});

describe('verifyPaymentOperation', () => {
  const lookup = createFixtureLookup();

  it('verifies the public testnet BONUSD payment snapshot and its Horizon operation ID', async () => {
    const data = await lookup(PUBLIC_BONUSD_PAYMENT_TX_HASH);
    expect(data).not.toBeNull();

    const result = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      data!.tx,
      data!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
        expectedOperationId: PUBLIC_BONUSD_PAYMENT_OP_ID,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.operationId).toBe(PUBLIC_BONUSD_PAYMENT_OP_ID);
      expect(result.amountStroops).toBe(5_000_000_000n);
      expect(result.ledger).toBe(6356804);
    }
  });

  it('rejects a mismatched expectedOperationId', async () => {
    const data = await lookup(PUBLIC_BONUSD_PAYMENT_TX_HASH);
    const result = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      data!.tx,
      data!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
        expectedOperationId: '99999999999999999',
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('OP_ID_MISMATCH');
    }
  });

  it('rejects failed transactions, non-payment operations, wrong asset, wrong target, and cap above payment', async () => {
    const failed = await lookup(FAILED_TX_HASH);
    const failedRes = verifyPaymentOperation(
      { networkPassphrase: TESTNET_PASSPHRASE, txHash: FAILED_TX_HASH, operationIndex: 0 },
      failed!.tx,
      failed!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(failedRes.ok).toBe(false);
    if (!failedRes.ok) expect(failedRes.code).toBe('TX_FAILED');

    const clawback = await lookup(PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH);
    const clawbackRes = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
        operationIndex: 0,
      },
      clawback!.tx,
      clawback!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(clawbackRes.ok).toBe(false);
    if (!clawbackRes.ok) expect(clawbackRes.code).toBe('NOT_A_PAYMENT');

    const wrongAsset = await lookup(PUBLIC_UNCAPUSD_PAYMENT_TX_HASH);
    const wrongAssetRes = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      wrongAsset!.tx,
      wrongAsset!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(wrongAssetRes.ok).toBe(false);
    if (!wrongAssetRes.ok) expect(wrongAssetRes.code).toBe('WRONG_ASSET');

    const realPayment = await lookup(PUBLIC_BONUSD_PAYMENT_TX_HASH);
    const wrongRecipientRes = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      realPayment!.tx,
      realPayment!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: OTHER_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(wrongRecipientRes.ok).toBe(false);
    if (!wrongRecipientRes.ok) expect(wrongRecipientRes.code).toBe('WRONG_RECIPIENT');

    const overCapRes = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      realPayment!.tx,
      realPayment!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: FIVE_HUNDRED_ONE_BONUSD,
      },
    );
    expect(overCapRes.ok).toBe(false);
    if (!overCapRes.ok) expect(overCapRes.code).toBe('CAP_EXCEEDS_PAYMENT');

    const batch = await lookup(BATCH_TX_HASH);
    const nonPaymentInBatch = verifyPaymentOperation(
      { networkPassphrase: TESTNET_PASSPHRASE, txHash: BATCH_TX_HASH, operationIndex: 2 },
      batch!.tx,
      batch!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(nonPaymentInBatch.ok).toBe(false);
    if (!nonPaymentInBatch.ok) expect(nonPaymentInBatch.code).toBe('NOT_A_PAYMENT');

    const outOfRange = verifyPaymentOperation(
      { networkPassphrase: TESTNET_PASSPHRASE, txHash: BATCH_TX_HASH, operationIndex: 99 },
      batch!.tx,
      batch!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.code).toBe('OP_INDEX_OUT_OF_RANGE');

    const zeroCap = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      realPayment!.tx,
      realPayment!.operations,
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: 0n,
      },
    );
    expect(zeroCap.ok).toBe(false);
    if (!zeroCap.ok) expect(zeroCap.code).toBe('INVALID_CAP');

    // Numeric Horizon TOID encoding op index 2 (1-based) cannot sit at operationIndex 0.
    const mismatchedToidOp = {
      ...realPayment!.operations[0]!,
      id: ((6356804n << 32n) | (4n << 12n) | 2n).toString(),
    };
    const toidMismatch = verifyPaymentOperation(
      {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      realPayment!.tx,
      [mismatchedToidOp],
      {
        assetCode: BONUSD_ASSET.code,
        assetIssuer: BONUSD_ASSET.issuer,
        target: KOFI_HOLDER,
        requestedCapStroops: HUNDRED_BONUSD,
      },
    );
    expect(toidMismatch.ok).toBe(false);
    if (!toidMismatch.ok) expect(toidMismatch.code).toBe('OP_ID_MISMATCH');
  });
});

describe('PaymentCaseRegistry — duplicate detection & valid multi-operation distinction', () => {
  it('detects two reports for the same payment even when external dossier IDs and txHash casing differ', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());

    const first = await registry.registerCase({
      externalCaseId: 'TICKET-PAYROLL-042',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH.toLowerCase(),
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(first.status).toBe('accepted');

    const second = await registry.registerCase({
      externalCaseId: 'SUPPORT-INCIDENT-099',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH.toUpperCase(),
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(second.status).toBe('duplicate_payment');
    if (first.status === 'accepted' && second.status === 'duplicate_payment') {
      expect(second.existingExternalCaseId).toBe('TICKET-PAYROLL-042');
      expect(second.canonicalKey).toBe(first.canonicalKey);
      expect(second.caseIdHex).toBe(first.caseIdHex);
    }
  });

  it('distinguishes two valid payment operations inside the same transaction AND across distinct transactions', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());

    const op0 = await registry.registerCase({
      externalCaseId: 'BATCH-OP-0',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: BATCH_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: FOUR_HUNDRED_BONUSD,
    });

    const op1 = await registry.registerCase({
      externalCaseId: 'BATCH-OP-1',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: BATCH_TX_HASH,
        operationIndex: 1,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    const otherTx = await registry.registerCase({
      externalCaseId: 'SEPARATE-TX-OP-0',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: SECOND_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(op0.status).toBe('accepted');
    expect(op1.status).toBe('accepted');
    expect(otherTx.status).toBe('accepted');

    if (op0.status === 'accepted' && op1.status === 'accepted' && otherTx.status === 'accepted') {
      const uniqueKeys = new Set([op0.canonicalKey, op1.canonicalKey, otherTx.canonicalKey]);
      const uniqueCaseIds = new Set([op0.caseIdHex, op1.caseIdHex, otherTx.caseIdHex]);
      expect(uniqueKeys.size).toBe(3);
      expect(uniqueCaseIds.size).toBe(3);
    }

    // Re-reporting op 1 under a new ticket ID is still caught as a duplicate.
    const dupOp1 = await registry.registerCase({
      externalCaseId: 'BATCH-OP-1-REFILE',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: BATCH_TX_HASH,
        operationIndex: 1,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });
    expect(dupOp1.status).toBe('duplicate_payment');
    if (dupOp1.status === 'duplicate_payment') {
      expect(dupOp1.existingExternalCaseId).toBe('BATCH-OP-1');
    }
  });

  it('rejects reusing an external dossier ID for a different valid payment', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());

    const first = await registry.registerCase({
      externalCaseId: 'SHARED-TICKET-ID',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: BATCH_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });
    expect(first.status).toBe('accepted');

    const second = await registry.registerCase({
      externalCaseId: 'SHARED-TICKET-ID',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: BATCH_TX_HASH,
        operationIndex: 1,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });
    expect(second.status).toBe('duplicate_external_id');
  });

  it('derives the exact same on-chain caseIdHex across two uncoordinated compliant clients', async () => {
    const deskA = new PaymentCaseRegistry(createFixtureLookup());
    const deskB = new PaymentCaseRegistry(createFixtureLookup());

    const fromA = await deskA.registerCase({
      externalCaseId: 'DESK-A-101',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    const fromB = await deskB.registerCase({
      externalCaseId: 'DESK-B-777',
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(fromA.status).toBe('accepted');
    expect(fromB.status).toBe('accepted');
    if (fromA.status === 'accepted' && fromB.status === 'accepted') {
      // Even without shared off-chain state, both submit the exact same BytesN<32> case_id,
      // so the unmodified ClawCap contract rejects the second open_case with CaseAlreadyExists (#6).
      expect(fromA.caseIdHex).toBe(fromB.caseIdHex);
    }
  });
});

describe('Executor pre-sign boundary against a client-bypassing operator', () => {
  const opened = (caseIdHex: string) => ({ caseIdHex, target: KOFI_HOLDER, capStroops: HUNDRED_BONUSD });
  const request = {
    reference: { networkPassphrase: TESTNET_PASSPHRASE, txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH, operationIndex: 0 },
    assetCode: BONUSD_ASSET.code,
    assetIssuer: BONUSD_ASSET.issuer,
    target: KOFI_HOLDER,
    capStroops: HUNDRED_BONUSD,
  };

  it.each([
    ['another account', { target: BONUSD_ASSET.issuer }, 'TARGET_MISMATCH'],
    ['a higher cap', { capStroops: HUNDRED_BONUSD + 1n }, 'CAP_TOO_HIGH'],
  ])('refuses signing when the right case ID was opened for %s', async (_label, change, code) => {
    const { caseIdHex } = normalizePaymentReference(request.reference);
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    const decision = await registry.verifyBeforeExecutorSign({ ...opened(caseIdHex), ...change }, request);
    expect(decision).toMatchObject({ approved: false, code });
  });

  it('approves signing when on-chain case_id matches the verified payment preimage', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    const canonical = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    });

    const decision = await registry.verifyBeforeExecutorSign(opened(canonical.caseIdHex), {
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(decision.approved).toBe(true);
  });

  it('refuses signing when an opener bypassed the client and opened an arbitrary case_id on-chain', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    const rogueOnChainCaseId = crypto
      .createHash('sha256')
      .update('rogue-operator-bypass-dossier-2')
      .digest('hex');

    const decision = await registry.verifyBeforeExecutorSign(opened(rogueOnChainCaseId), {
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(decision.approved).toBe(false);
    if (!decision.approved) {
      expect(decision.code).toBe('CASE_ID_MISMATCH');
      expect(decision.onChainCaseIdHex).toBe(rogueOnChainCaseId);
    }
  });

  it('refuses signing when the referenced transaction does not exist', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    const missingTx = 'ff'.repeat(32);
    const canonical = normalizePaymentReference({
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: missingTx,
      operationIndex: 0,
    });

    const decision = await registry.verifyBeforeExecutorSign(opened(canonical.caseIdHex), {
      reference: {
        networkPassphrase: TESTNET_PASSPHRASE,
        txHash: missingTx,
        operationIndex: 0,
      },
      assetCode: BONUSD_ASSET.code,
      assetIssuer: BONUSD_ASSET.issuer,
      target: KOFI_HOLDER,
      capStroops: HUNDRED_BONUSD,
    });

    expect(decision.approved).toBe(false);
    if (!decision.approved) {
      expect(decision.code).toBe('INVALID_PAYMENT');
      expect(decision.paymentFailureCode).toBe('TX_NOT_FOUND');
    }
  });
});

describe('createHorizonLookup', () => {
  it('performs read-only GET requests and returns null on 404', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.includes('404')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith('/operations?limit=200&order=asc')) {
        return new Response(
          JSON.stringify({
            _embedded: {
              records: [
                {
                  id: PUBLIC_BONUSD_PAYMENT_OP_ID,
                  type: 'payment',
                  transaction_hash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
                  transaction_successful: true,
                  asset_code: BONUSD_ASSET.code,
                  asset_issuer: BONUSD_ASSET.issuer,
                  from: BONUSD_ASSET.issuer,
                  to: KOFI_HOLDER,
                  amount: '500.0000000',
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          hash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
          ledger: 6356804,
          successful: true,
        }),
        { status: 200 },
      );
    };

    const lookup = createHorizonLookup('https://horizon-testnet.stellar.org/', mockFetch);
    const found = await lookup(PUBLIC_BONUSD_PAYMENT_TX_HASH.toUpperCase());
    expect(found).not.toBeNull();
    expect(found?.tx.ledger).toBe(6356804);
    expect(found?.operations).toHaveLength(1);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(calls[0]?.url).toBe(
      `https://horizon-testnet.stellar.org/transactions/${PUBLIC_BONUSD_PAYMENT_TX_HASH}`,
    );

    const missing = await lookup('404'.padEnd(64, '0'));
    expect(missing).toBeNull();
  });
});

describe('duplicate payroll reports', () => {
  const original = { networkPassphrase: TESTNET_PASSPHRASE, txHash: BATCH_TX_HASH, operationIndex: 1 };
  const repeat = { ...original, txHash: SECOND_PAYMENT_TX_HASH, operationIndex: 0 };
  const request = { externalCaseId: 'ticket', original, reference: repeat, target: KOFI_HOLDER,
    assetCode: BONUSD_ASSET.code, assetIssuer: BONUSD_ASSET.issuer, capStroops: HUNDRED_BONUSD };
  it('only registers and signs the later matching payment', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    const reversed = { ...request, original: repeat, reference: original };
    expect((await registry.registerDuplicate(reversed)).status).toBe('invalid_payment');
    expect((await registry.registerDuplicate(request)).status).toBe('accepted');
    const opened = { ...request, caseIdHex: normalizePaymentReference(original).caseIdHex };
    expect((await registry.signDuplicate(opened, reversed)).approved).toBe(false);
    expect((await registry.signDuplicate({ ...opened, caseIdHex: normalizePaymentReference(repeat).caseIdHex }, request)).approved).toBe(true);
  });
  it('rejects a self-pair, different amounts and different networks', async () => {
    const registry = new PaymentCaseRegistry(createFixtureLookup());
    for (const prior of [repeat, { ...original, operationIndex: 0 }, { ...original, networkPassphrase: MAINNET_PASSPHRASE }]) {
      expect((await registry.registerDuplicate({ ...request, original: prior })).status).toBe('invalid_payment');
    }
  });
});
