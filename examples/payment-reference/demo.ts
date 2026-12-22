import crypto from 'node:crypto';
import {
  BATCH_TX_HASH,
  BONUSD_ASSET,
  createFixtureLookup,
  FAILED_TX_HASH,
  KOFI_HOLDER,
  PUBLIC_BONUSD_PAYMENT_OP_ID,
  PUBLIC_BONUSD_PAYMENT_TX_HASH,
  PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
  PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
  SECOND_PAYMENT_TX_HASH,
  TESTNET_PASSPHRASE,
} from './fixtures.js';
import { createHorizonLookup } from './horizon-lookup.js';
import {
  normalizePaymentReference,
  PaymentCaseRegistry,
  type PaymentLookup,
} from './payment-reference.js';

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const HUNDRED_BONUSD = 1_000_000_000n;
const FOUR_HUNDRED_BONUSD = 4_000_000_000n;
const FIVE_HUNDRED_ONE_BONUSD = 5_010_000_000n;
const BONUSD_TARGET = {
  assetCode: BONUSD_ASSET.code,
  assetIssuer: BONUSD_ASSET.issuer,
  target: KOFI_HOLDER,
} as const;

function assertCheck(condition: boolean, label: string, detail: string): void {
  if (!condition) {
    throw new Error(`FAIL [${label}]: ${detail}`);
  }
  console.log(`PASS [${label}] ${detail}`);
}

async function runCoreChecks(lookup: PaymentLookup, sourceLabel: string): Promise<void> {
  const registry = new PaymentCaseRegistry(lookup);

  // 1. First report for the public BONUSD payment succeeds and derives a deterministic case_id.
  const firstReport = await registry.registerCase({
    externalCaseId: 'TICKET-PAYROLL-042',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
    expectedOperationId: PUBLIC_BONUSD_PAYMENT_OP_ID,
  });
  assertCheck(
    firstReport.status === 'accepted',
    `${sourceLabel}: first report`,
    firstReport.status === 'accepted'
      ? `accepted dossier=${firstReport.externalCaseId} op=${firstReport.operationId} caseId=${firstReport.caseIdHex.slice(0, 16)}...`
      : JSON.stringify(firstReport),
  );

  // 2. Second report for the same payment under a different dossier ID & uppercase txHash is blocked.
  const duplicateReport = await registry.registerCase({
    externalCaseId: 'SUPPORT-INCIDENT-099',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH.toUpperCase(),
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    duplicateReport.status === 'duplicate_payment' &&
      duplicateReport.existingExternalCaseId === 'TICKET-PAYROLL-042',
    `${sourceLabel}: duplicate payment with different dossier ID`,
    duplicateReport.status === 'duplicate_payment'
      ? `rejected dossier=${duplicateReport.externalCaseId} (already bound to ${duplicateReport.existingExternalCaseId}, same caseId=${duplicateReport.caseIdHex.slice(0, 16)}...)`
      : JSON.stringify(duplicateReport),
  );

  // 3. Wrong asset (UNCAPUSD) and non-payment operation (clawback) are rejected.
  const wrongAsset = await registry.registerCase({
    externalCaseId: 'TICKET-WRONG-ASSET',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    wrongAsset.status === 'invalid_payment' && wrongAsset.code === 'WRONG_ASSET',
    `${sourceLabel}: wrong asset rejected`,
    wrongAsset.status === 'invalid_payment' ? `${wrongAsset.code}: ${wrongAsset.message}` : 'unexpected accept',
  );

  const nonPayment = await registry.registerCase({
    externalCaseId: 'TICKET-CLAWBACK-OP',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    nonPayment.status === 'invalid_payment' && nonPayment.code === 'NOT_A_PAYMENT',
    `${sourceLabel}: non-payment op rejected`,
    nonPayment.status === 'invalid_payment' ? `${nonPayment.code}: ${nonPayment.message}` : 'unexpected accept',
  );

  // 4. Cap exceeding the verified payment amount is rejected.
  const overPaymentCap = await registry.registerCase({
    externalCaseId: 'TICKET-OVER-PAYMENT',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: FIVE_HUNDRED_ONE_BONUSD,
  });
  assertCheck(
    overPaymentCap.status === 'invalid_payment' && overPaymentCap.code === 'CAP_EXCEEDS_PAYMENT',
    `${sourceLabel}: cap > payment rejected`,
    overPaymentCap.status === 'invalid_payment'
      ? `${overPaymentCap.code}: ${overPaymentCap.message}`
      : 'unexpected accept',
  );

  // 5. Operator bypass check: executor verifies on-chain case_id against canonical payment preimage.
  const canonical = normalizePaymentReference({
    networkPassphrase: TESTNET_PASSPHRASE,
    txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
    operationIndex: 0,
  });
  const rogueCaseId = crypto.createHash('sha256').update('bypass-arbitrary-case-2').digest('hex');

  // In production, read these three values from the live contract with get_case.
  const openedCase = { caseIdHex: canonical.caseIdHex, target: BONUSD_TARGET.target, capStroops: HUNDRED_BONUSD };
  const validSign = await registry.verifyBeforeExecutorSign(openedCase, {
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    validSign.approved,
    `${sourceLabel}: executor pre-sign check (canonical case_id)`,
    `approved caseId=${canonical.caseIdHex.slice(0, 16)}...`,
  );

  const rogueSign = await registry.verifyBeforeExecutorSign({ ...openedCase, caseIdHex: rogueCaseId }, {
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    !rogueSign.approved && rogueSign.code === 'CASE_ID_MISMATCH',
    `${sourceLabel}: executor pre-sign check (bypassed opener arbitrary case_id)`,
    !rogueSign.approved ? `${rogueSign.code}: refused rogue caseId=${rogueCaseId.slice(0, 16)}...` : 'unexpected approval',
  );
}

async function runMultiOperationFixtureChecks(): Promise<void> {
  const registry = new PaymentCaseRegistry(createFixtureLookup());

  // Two distinct valid payment operations inside one batch transaction.
  const op0 = await registry.registerCase({
    externalCaseId: 'BATCH-PAY-0',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: BATCH_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: FOUR_HUNDRED_BONUSD,
  });

  const op1 = await registry.registerCase({
    externalCaseId: 'BATCH-PAY-1',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: BATCH_TX_HASH,
      operationIndex: 1,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });

  // A third valid payment in a separate transaction.
  const tx2Op0 = await registry.registerCase({
    externalCaseId: 'SEPARATE-TX-PAY-0',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: SECOND_PAYMENT_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });

  const allDistinct =
    op0.status === 'accepted' &&
    op1.status === 'accepted' &&
    tx2Op0.status === 'accepted' &&
    new Set([op0.caseIdHex, op1.caseIdHex, tx2Op0.caseIdHex]).size === 3;

  assertCheck(
    allDistinct,
    'fixture: distinct valid payment operations',
    op0.status === 'accepted' && op1.status === 'accepted' && tx2Op0.status === 'accepted'
      ? `3 distinct caseIds: batch#0=${op0.caseIdHex.slice(0, 12)}..., batch#1=${op1.caseIdHex.slice(0, 12)}..., tx2#0=${tx2Op0.caseIdHex.slice(0, 12)}...`
      : 'unexpected rejection',
  );

  // Failed transaction is rejected.
  const failedTx = await registry.registerCase({
    externalCaseId: 'FAILED-TX-REPORT',
    reference: {
      networkPassphrase: TESTNET_PASSPHRASE,
      txHash: FAILED_TX_HASH,
      operationIndex: 0,
    },
    ...BONUSD_TARGET,
    capStroops: HUNDRED_BONUSD,
  });
  assertCheck(
    failedTx.status === 'invalid_payment' && failedTx.code === 'TX_FAILED',
    'fixture: failed transaction rejected',
    failedTx.status === 'invalid_payment' ? `${failedTx.code}: ${failedTx.message}` : 'unexpected accept',
  );
}

async function main(): Promise<void> {
  const liveMode = process.argv.includes('--live');
  console.log(
    liveMode
      ? `ClawCap off-chain payment-reference demo (LIVE read-only Horizon GET: ${DEFAULT_HORIZON_URL})`
      : 'ClawCap off-chain payment-reference demo (OFFLINE explicit fixtures)',
  );
  console.log('No contract changes, no keys, no transactions.\n');

  if (liveMode) {
    await runCoreChecks(createHorizonLookup(DEFAULT_HORIZON_URL), 'live-horizon');
  } else {
    await runCoreChecks(createFixtureLookup(), 'fixture');
  }
  await runMultiOperationFixtureChecks();

  console.log('\nBoundary reminder:');
  console.log(
    '- Guaranteed off-chain: compliant clients deduplicate reports of the same payment across differing dossier IDs, distinguish separate payment operations, and verifying executors reject rogue arbitrary on-chain case_ids.',
  );
  console.log(
    '- Not guaranteed if all roles bypass the client: the unmodified ClawCap contract treats case_id as opaque BytesN<32> and only bounds total exposure via max_case_cap, max_window_cap, role separation, and 2-of-2 executor quorum.',
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
