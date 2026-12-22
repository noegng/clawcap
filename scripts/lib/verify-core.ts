export interface TestnetDeployment {
  network: 'testnet';
  horizonUrl: string;
  rpcUrl: string;
  assetCode: string;
  issuerPublicKey: string;
  sacContractId: string;
  clawcapContractId: string;
  openerPublicKey: string;
  executorAPublicKey: string;
  executorBPublicKey: string;
  holderPublicKey: string;
  maxCaseCap: string;
  maxWindowCap: string;
  windowLedgers: number;
  deployedAt: string;
}

export interface TestnetProof {
  failedTransactions: Record<'typo' | 'drain' | 'replay', string>;
  caseIdHex: string;
  caseCap: string;
  holderBalanceBefore: string;
  holderBalanceAfter: string;
  issuerMasterWeight: number;
  issuerSignersCount: number;
  sacAdminContractId: string;
  openCaseTxHash: string;
  reject101Error: string;
  accept100TxHash: string;
  accept100Ledger: number;
  rejectReplay1Error: string;
  rejectClassicBypassError: string;
  rejectExecutorOpenCaseError: string;
  baselineAssetCode: string;
  baselineIssuerPublicKey: string;
  baselineAccept101TxHash: string;
  baselineBalanceBefore: string;
  baselineBalanceAfter: string;
}

export interface HorizonSignerLike {
  key: string;
  weight: number;
  type?: string;
}

export interface HorizonBalanceLike {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
}

export interface HorizonAccountLike {
  id?: string;
  account_id?: string;
  thresholds: {
    master_weight?: number;
    low_threshold?: number;
    med_threshold?: number;
    high_threshold?: number;
  };
  signers: HorizonSignerLike[];
  balances?: HorizonBalanceLike[];
}

export interface IssuerLockCheckResult {
  locked: boolean;
  masterWeight: number;
  activeSignersCount: number;
  reason?: string;
}

export interface BalanceTransitionResult {
  valid: boolean;
  beforeStroops: bigint;
  afterStroops: bigint;
  deltaStroops: bigint;
  expectedClawbackStroops: bigint;
  reason?: string;
}

export const STROOPS_PER_UNIT = 10_000_000n;
export const CASE_ALREADY_EXISTS_ERROR_CODE = 6;
export const CASE_EXPIRED_ERROR_CODE = 8;
export const EXCEEDS_CASE_CAP_ERROR_CODE = 11;

const CONTRACT_ERROR_REGEX = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i;
const STELLAR_SECRET_KEY_REGEX = /\bS[A-Z2-7]{55}\b/;

/**
 * Verifies that a Classic Stellar issuer account fetched from Horizon is permanently locked:
 * - master weight is 0 (from `thresholds.master_weight` when present, or the master key signer entry)
 * - no signer in `signers` has `weight > 0`
 */
export function checkIssuerLocked(account: HorizonAccountLike): IssuerLockCheckResult {
  const accountId = account.id ?? account.account_id;
  const masterSigner = accountId
    ? account.signers.find((signer) => signer.key === accountId)
    : undefined;

  const masterWeight =
    typeof account.thresholds?.master_weight === 'number'
      ? account.thresholds.master_weight
      : masterSigner?.weight;

  const activeSigners = account.signers.filter((signer) => signer.weight > 0);

  if (masterWeight === undefined) {
    return {
      locked: false,
      masterWeight: Number.NaN,
      activeSignersCount: activeSigners.length,
      reason: 'Horizon did not report the master key weight',
    };
  }

  if (masterWeight !== 0) {
    return {
      locked: false,
      masterWeight,
      activeSignersCount: activeSigners.length,
      reason: `Expected master_weight === 0, got ${masterWeight}`,
    };
  }

  if (activeSigners.length > 0) {
    return {
      locked: false,
      masterWeight,
      activeSignersCount: activeSigners.length,
      reason: `Expected 0 active signers (weight > 0), found ${activeSigners.length}`,
    };
  }

  return {
    locked: true,
    masterWeight: 0,
    activeSignersCount: 0,
  };
}

/**
 * Extracts a Soroban contract error code (e.g. `11` from `Error(Contract, #11)`)
 * from an RPC simulation response or raw error string.
 */
export function extractContractErrorCode(simulationOrError: unknown): number | null {
  const candidate = extractErrorString(simulationOrError);
  if (!candidate) {
    return null;
  }
  const match = CONTRACT_ERROR_REGEX.exec(candidate);
  if (!match || !match[1]) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isNaN(parsed) ? null : parsed;
}

export function hasContractErrorCode(
  simulationOrError: unknown,
  expectedCode: number,
): boolean {
  return extractContractErrorCode(simulationOrError) === expectedCode;
}

function extractErrorString(input: unknown): string | null {
  if (typeof input === 'string') {
    return input;
  }
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    if (typeof record.error === 'string') {
      return record.error;
    }
    if (typeof record.message === 'string') {
      return record.message;
    }
  }
  return null;
}

/**
 * Converts a Stellar decimal amount string (up to 7 decimal places, e.g. "400.0000000")
 * into exact stroops as a bigint without floating-point rounding.
 */
export function decimalToStroops(decimalAmount: string): bigint {
  const trimmed = decimalAmount.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(`Invalid Stellar decimal amount: "${decimalAmount}"`);
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(7, '0');
  return BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(paddedFrac);
}

/**
 * Reads an issued asset's balance in stroops from a Horizon account response.
 */
export function getAssetBalanceStroops(
  account: HorizonAccountLike,
  assetCode: string,
  issuerPublicKey: string,
): bigint | null {
  if (!account.balances) {
    return null;
  }
  const entry = account.balances.find(
    (b) => b.asset_code === assetCode && b.asset_issuer === issuerPublicKey,
  );
  if (!entry) {
    return null;
  }
  return decimalToStroops(entry.balance);
}

/**
 * Verifies balance consistency before and after a clawback (e.g. 500 -> 400 BONUSD for 100 BONUSD cap).
 */
export function checkBalanceTransition(
  beforeStroops: string | bigint,
  afterStroops: string | bigint,
  expectedClawbackStroops: string | bigint,
): BalanceTransitionResult {
  const before = typeof beforeStroops === 'bigint' ? beforeStroops : BigInt(beforeStroops);
  const after = typeof afterStroops === 'bigint' ? afterStroops : BigInt(afterStroops);
  const expected =
    typeof expectedClawbackStroops === 'bigint'
      ? expectedClawbackStroops
      : BigInt(expectedClawbackStroops);
  const delta = before - after;

  if (expected <= 0n) {
    return {
      valid: false,
      beforeStroops: before,
      afterStroops: after,
      deltaStroops: delta,
      expectedClawbackStroops: expected,
      reason: `Expected clawback amount must be > 0, got ${expected}`,
    };
  }

  if (before < 0n || after < 0n) {
    return {
      valid: false,
      beforeStroops: before,
      afterStroops: after,
      deltaStroops: delta,
      expectedClawbackStroops: expected,
      reason: `Balances must be non-negative (before=${before}, after=${after})`,
    };
  }

  if (delta !== expected) {
    return {
      valid: false,
      beforeStroops: before,
      afterStroops: after,
      deltaStroops: delta,
      expectedClawbackStroops: expected,
      reason: `Balance delta ${delta} does not match expected clawback ${expected}`,
    };
  }

  return {
    valid: true,
    beforeStroops: before,
    afterStroops: after,
    deltaStroops: delta,
    expectedClawbackStroops: expected,
  };
}

/** The parts of a Horizon operation record that identify what a receipt did. */
export interface HorizonOperationLike {
  type: string;
  transaction_successful: boolean;
  source_account: string;
  /** For contract calls: contract address, function name, then arguments, as base64 ScVals. */
  parameters?: { value: string }[] | null;
  asset_balance_changes?: AssetMovement[] | null;
}

export interface AssetMovement {
  type: string;
  asset_code?: string;
  asset_issuer?: string;
  from?: string;
  amount: string;
}

export interface ExpectedInvocation {
  source: string;
  /** Contract address, function name and arguments, as base64 ScVals. */
  call: readonly string[];
  successful: boolean;
  /** The only balance change a successful call must cause. Omit when it moves nothing. */
  clawback?: { assetCode: string; assetIssuer: string; from: string; amountStroops: bigint };
}

/** Returns how a recorded transaction differs from the contract call it is said to be, or null. */
export function findInvocationProblem(
  operations: readonly HorizonOperationLike[],
  expected: ExpectedInvocation,
): string | null {
  const [op] = operations;
  if (!op || operations.length !== 1) return `expected one operation, found ${operations.length}`;
  if (op.type !== 'invoke_host_function') return `expected a contract call, found ${op.type}`;
  if (op.transaction_successful !== expected.successful) {
    return expected.successful ? 'the transaction failed' : 'the transaction succeeded';
  }
  if (op.source_account !== expected.source) return `unexpected sender ${op.source_account}`;
  const call = (op.parameters ?? []).map((parameter) => parameter.value);
  if (call.length !== expected.call.length || call.some((value, i) => value !== expected.call[i])) {
    return 'the contract, function or arguments differ';
  }

  const movements = op.asset_balance_changes ?? [];
  if (movements.length !== (expected.clawback ? 1 : 0)) {
    return `unexpected number of balance changes: ${movements.length}`;
  }
  const [movement] = movements;
  if (
    movement &&
    expected.clawback &&
    (movement.type !== 'clawback' ||
      movement.asset_code !== expected.clawback.assetCode ||
      movement.asset_issuer !== expected.clawback.assetIssuer ||
      movement.from !== expected.clawback.from ||
      decimalToStroops(movement.amount) !== expected.clawback.amountStroops)
  ) {
    return 'the balance change is not the expected clawback';
  }
  return null;
}

/**
 * Recursively scans a JSON-serializable value for 56-character Stellar secret keys (`S...`).
 * Returns the list of field paths where a potential secret was detected.
 */
export function findSecretLeaks(value: unknown, currentPath = '$'): string[] {
  const leaks: string[] = [];

  if (typeof value === 'string') {
    if (STELLAR_SECRET_KEY_REGEX.test(value)) {
      leaks.push(currentPath);
    }
    return leaks;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      leaks.push(...findSecretLeaks(item, `${currentPath}[${index}]`));
    });
    return leaks;
  }

  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (STELLAR_SECRET_KEY_REGEX.test(key)) {
        leaks.push(`${currentPath}.<key>`);
      }
      leaks.push(...findSecretLeaks(nested, `${currentPath}.${key}`));
    }
  }

  return leaks;
}

/**
 * Throws an error if any 56-character Stellar secret key (`S...`) is found in `value`.
 */
export function assertNoSecretLeaks(value: unknown, label = 'JSON payload'): void {
  const leaks = findSecretLeaks(value);
  if (leaks.length > 0) {
    throw new Error(
      `Refusing to proceed: detected Stellar secret key(s) in ${label} at ${leaks.join(', ')}`,
    );
  }
}
