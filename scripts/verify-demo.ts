// `pnpm verify`: checks every published receipt and the live contracts on Stellar testnet.
// Read-only. Receipts are decoded, so a real but unrelated transaction does not pass.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Networks } from '@stellar/stellar-sdk';
import { normalizePaymentReference } from '../examples/payment-reference/payment-reference.js';
import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';
import { checkTwoOfTwoIssuer } from './lib/multisig-core.js';
import { findPaymentCaseProblem, type PaymentCaseProof } from './lib/payment-case-core.js';
import { DeploymentReader, runAndReport, type Check } from './lib/testnet-read.js';
import {
  assertNoSecretLeaks,
  decimalToStroops,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  getAssetBalanceStroops,
  type TestnetDeployment,
  type TestnetProof,
} from './lib/verify-core.js';

const DEPLOYMENTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deployments');

interface RepeatedCorrection {
  issuer: string;
  holder: string;
  receipts: { hash: string }[];
}

interface ClassicOperation {
  type: string;
  transaction_successful: boolean;
  from?: string;
  to?: string;
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
}

const units = (amount: string): bigint => decimalToStroops(amount);

async function readRecord<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(path.join(DEPLOYMENTS_DIR, file), 'utf8')) as T;
}

function assertBalance(actual: bigint | null, expected: bigint): void {
  if (actual !== expected) throw new Error(`expected a balance of ${expected} stroops, got ${String(actual)}`);
}

async function assertClassic(
  reader: DeploymentReader,
  hash: string,
  expected: Omit<ClassicOperation, 'transaction_successful'>,
): Promise<void> {
  const operations = (await reader.operations(hash)) as unknown as ClassicOperation[];
  const [op] = operations;
  const matches = Object.entries(expected).every(([key, value]) => op?.[key as keyof ClassicOperation] === value);
  if (!op?.transaction_successful || operations.length !== 1 || !matches) {
    throw new Error(`${hash} is not the recorded ${expected.type}`);
  }
}

async function main(): Promise<void> {
  const [deployment, proof, repeated, fractional, payment] = await Promise.all([
    readRecord<TestnetDeployment>('testnet.json'),
    readRecord<TestnetProof>('testnet-proof.json'),
    readRecord<RepeatedCorrection>('repeated-correction.json'),
    readRecord<FractionalCorrectionProof>('fractional-correction.json'),
    readRecord<PaymentCaseProof>('payment-case.json'),
  ]);
  const kofi = new DeploymentReader(deployment);
  const split = new DeploymentReader(fractional);
  const duplicate = new DeploymentReader(payment);
  const caseCap = BigInt(proof.caseCap);

  const checks: Check[] = [
    ['Deployment records contain no Stellar secret key', async () => {
      const files = (await fs.readdir(DEPLOYMENTS_DIR)).filter((file) => file.endsWith('.json'));
      for (const file of files) assertNoSecretLeaks(await readRecord(file), file);
      return files.join(', ');
    }],
    ['Three ClawCap contracts run the published code, with locked issuers and the published roles and limits', async () => {
      const { maxCaseCap, maxWindowCap, windowLedgers } = deployment;
      await Promise.all([
        kofi.assertPublishedDeployment(deployment),
        split.assertPublishedDeployment({ maxCaseCap, maxWindowCap, windowLedgers }),
        duplicate.assertPublishedDeployment(payment),
      ]);
      return `${deployment.assetCode}, ${fractional.assetCode}, ${payment.assetCode}`;
    }],
    ['Case #42: 100 recovered under a cap of 100, 400 left', async () => {
      const { caseIdHex } = proof;
      const live = await kofi.getCase(caseIdHex);
      if (live.target !== deployment.holderPublicKey || live.cap !== caseCap || live.used !== caseCap) {
        throw new Error('the live case differs from the record');
      }
      const opened = { caseIdHex, cap: caseCap, expiryLedger: live.expiry_ledger, successful: true };
      await Promise.all([
        kofi.assertOpenCase(proof.openCaseTxHash, opened),
        kofi.assertClawback(proof.accept100TxHash, { caseIdHex, amount: caseCap, successful: true }),
      ]);
      assertBalance(await kofi.holderBalance(), units('400'));
      return `tx=${proof.accept100TxHash}`;
    }],
    ['Case #42: signed requests for 101, 500 and 1 more were refused on the ledger', async () => {
      const { typo, drain, replay } = proof.failedTransactions;
      const refused = { caseIdHex: proof.caseIdHex, successful: false };
      await Promise.all([
        kofi.assertClawback(typo, { ...refused, amount: units('101') }),
        kofi.assertClawback(drain, { ...refused, amount: units('500') }),
        kofi.assertClawback(replay, { ...refused, amount: units('1') }),
      ]);
      const recorded = [proof.reject101Error, proof.rejectReplay1Error];
      if (recorded.some((error) => error !== `Error(Contract, #${EXCEEDS_CASE_CAP_ERROR_CODE})`)) {
        throw new Error(`unexpected recorded reasons ${recorded.join(', ')}`);
      }
      return [typo, drain, replay].join(' ');
    }],
    ['Case #42: an officer could not open a case', async () => {
      const hash = /[0-9a-f]{64}/i.exec(proof.rejectExecutorOpenCaseError)?.[0];
      if (!hash) throw new Error('no transaction recorded for the wrong-role attempt');
      await kofi.assertOpenCaseRefusedFrom(hash, deployment.executorAPublicKey);
      return `tx=${hash}`;
    }],
    ['Case #42: the live contract still refuses 101, another 100 and 1 more (simulation)', async () => {
      const refusals = await Promise.all(
        ['101', '100', '1'].map((amount) => kofi.assertClawbackRefusedNow(proof.caseIdHex, units(amount))),
      );
      return refusals[0]!;
    }],
    ['One duplicate payment: recovered once, then the same request and a second ticket refused on the ledger', async () => {
      const { caseIdHex } = normalizePaymentReference({
        networkPassphrase: Networks.TESTNET,
        ...payment.duplicatePayment,
      });
      const problem = findPaymentCaseProblem(payment, caseIdHex);
      if (problem) throw new Error(problem);
      const amount = BigInt(payment.recovery.amountStroops);
      const opened = { caseIdHex, cap: amount, expiryLedger: payment.openCase.expiryLedger };
      await Promise.all([
        ...payment.payments.map(({ txHash, amountStroops }) =>
          assertClassic(duplicate, txHash, {
            type: 'payment',
            to: payment.holderPublicKey,
            asset_code: payment.assetCode,
            asset_issuer: payment.issuerPublicKey,
            amount: `${BigInt(amountStroops) / units('1')}.0000000`,
          }),
        ),
        duplicate.assertOpenCase(payment.openCase.txHash, { ...opened, successful: true }),
        duplicate.assertClawback(payment.wholeBalance.failedTxHash, {
          caseIdHex,
          amount: BigInt(payment.wholeBalance.amountStroops),
          successful: false,
        }),
        duplicate.assertClawback(payment.recovery.txHash, { caseIdHex, amount, successful: true }),
        duplicate.assertClawback(payment.secondRecovery.failedTxHash, { caseIdHex, amount, successful: false }),
        duplicate.assertOpenCase(payment.secondTicket.failedTxHash, { ...opened, successful: false }),
        duplicate.assertClawbackRefusedNow(caseIdHex, amount),
        duplicate.assertCaseIdRefusedNow(opened),
      ]);
      assertBalance(await duplicate.holderBalance(), BigInt(payment.balanceAfterStroops));
      return `300 + 100 + 100 paid, 100 recovered, 400 left ${payment.assetCode}`;
    }],
    ['Two smaller requests: 60 recovered, a second 60 refused on a cap of 100', async () => {
      const record = checkFractionalCorrectionProof(fractional);
      if (!record.valid) throw new Error(record.reason);
      const { caseIdHex, firstClawback, secondClawbackAttempt: second } = fractional;
      const liveCase = checkFractionalLiveCase(fractional, await split.getCase(caseIdHex));
      if (!liveCase.valid) throw new Error(liveCase.reason);
      const secondAmount = BigInt(second.amountStroops);
      await Promise.all([
        split.assertOpenCase(fractional.openCase.txHash, {
          caseIdHex,
          cap: BigInt(fractional.caseCapStroops),
          expiryLedger: fractional.openCase.expiryLedger,
          successful: true,
        }),
        split.assertClawback(firstClawback.txHash, {
          caseIdHex,
          amount: BigInt(firstClawback.amountStroops),
          successful: true,
        }),
        split.assertClawback(second.failedTxHash, { caseIdHex, amount: secondAmount, successful: false }),
        split.assertClawbackRefusedNow(caseIdHex, secondAmount),
      ]);
      assertBalance(await split.holderBalance(), BigInt(firstClawback.balanceAfterStroops));
      return `500 → 440 ${fractional.assetCode}`;
    }],
    ['Without ClawCap: two signed withdrawals of 100 both went through', async () => {
      const issuer = checkTwoOfTwoIssuer(await kofi.account(repeated.issuer));
      if (!issuer.valid) throw new Error(issuer.reason);
      const hashes = new Set(repeated.receipts.map(({ hash }) => hash));
      if (hashes.size !== 2) throw new Error('expected two distinct withdrawals');
      await Promise.all(
        [...hashes].map(async (hash) => {
          await assertClassic(kofi, hash, {
            type: 'clawback',
            from: repeated.holder,
            asset_code: 'MSIGUSD',
            asset_issuer: repeated.issuer,
            amount: '100.0000000',
          });
          if ((await kofi.signatureCount(hash)) !== 2) throw new Error(`${hash} does not carry two signatures`);
        }),
      );
      assertBalance(getAssetBalanceStroops(await kofi.account(repeated.holder), 'MSIGUSD', repeated.issuer), units('300'));
      return '500 → 400 → 300 MSIGUSD';
    }],
    ['Without ClawCap: a plain issuer took 101', async () => {
      const { baselineAssetCode: code, baselineIssuerPublicKey: issuer } = proof;
      await assertClassic(kofi, proof.baselineAccept101TxHash, {
        type: 'clawback',
        from: deployment.holderPublicKey,
        asset_code: code,
        asset_issuer: issuer,
        amount: '101.0000000',
      });
      assertBalance(getAssetBalanceStroops(await kofi.account(deployment.holderPublicKey), code, issuer), units('399'));
      return `500 → 399 ${code}`;
    }],
  ];

  await runAndReport('ClawCap on Stellar testnet', checks);
}

main().catch((err) => {
  console.error('[FAIL] Verification aborted:', err instanceof Error ? err.message : err);
  process.exit(1);
});
