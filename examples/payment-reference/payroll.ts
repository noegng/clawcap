// Run from the repository root with pnpm exec tsx examples/payment-reference/payroll.ts
import assert from 'node:assert/strict';
import { PaymentCaseRegistry } from './payment-reference.js';
import {
  createFixtureLookup, TESTNET_PASSPHRASE, PUBLIC_BONUSD_PAYMENT_TX_HASH,
  PUBLIC_BONUSD_PAYMENT_OP_ID, BONUSD_ASSET, KOFI_HOLDER,
} from './fixtures.js';

// Share a registry across tickets. Production services need durable, atomic storage.
const payroll = new PaymentCaseRegistry(createFixtureLookup());
const report = (externalCaseId: string) => payroll.registerCase({
  externalCaseId,
  reference: {
    networkPassphrase: TESTNET_PASSPHRASE,
    txHash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
    operationIndex: 0,
  },
  expectedOperationId: PUBLIC_BONUSD_PAYMENT_OP_ID,
  assetCode: BONUSD_ASSET.code,
  assetIssuer: BONUSD_ASSET.issuer,
  target: KOFI_HOLDER,
  capStroops: 1_000_000_000n,
});

const first = await report('payroll-42');
const repeat = await report('support-73');
assert.equal(first.status, 'accepted');
assert.equal(repeat.status, 'duplicate_payment');
console.log(first.status, first.caseIdHex);
console.log(repeat.status);
