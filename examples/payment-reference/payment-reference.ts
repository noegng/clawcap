import crypto from 'node:crypto';

export interface PaymentReferenceInput {
  networkPassphrase: string;
  txHash: string;
  operationIndex: number;
}

export interface CanonicalPaymentReference {
  version: 'v1';
  networkPassphrase: string;
  networkIdHex: string;
  txHash: string;
  operationIndex: number;
  canonicalKey: string;
  caseIdHex: string;
}

export interface HorizonTransactionRecord {
  hash: string;
  ledger: number;
  successful: boolean;
}

export interface HorizonOperationRecord {
  id: string;
  type: string;
  transaction_hash: string;
  transaction_successful: boolean;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  from?: string;
  to?: string;
  amount?: string;
}

export interface HorizonTransactionBundle {
  tx: HorizonTransactionRecord;
  operations: HorizonOperationRecord[];
}

export type PaymentLookup = (txHash: string) => Promise<HorizonTransactionBundle | null>;

export interface ExpectedPaymentCriteria {
  assetCode: string;
  assetIssuer: string;
  target: string;
  requestedCapStroops: bigint;
  expectedOperationId?: string;
}

export type PaymentFailureCode =
  | 'INVALID_REFERENCE'
  | 'TX_NOT_FOUND'
  | 'TX_FAILED'
  | 'OP_INDEX_OUT_OF_RANGE'
  | 'OP_ID_MISMATCH'
  | 'NOT_A_PAYMENT'
  | 'WRONG_ASSET'
  | 'WRONG_RECIPIENT'
  | 'INVALID_CAP'
  | 'INVALID_AMOUNT'
  | 'CAP_EXCEEDS_PAYMENT';

export type PaymentVerificationResult =
  | {
      ok: true;
      reference: CanonicalPaymentReference;
      operationId: string;
      from: string;
      to: string;
      assetCode: string;
      assetIssuer: string;
      amountStroops: bigint;
      ledger: number;
    }
  | {
      ok: false;
      code: PaymentFailureCode;
      message: string;
    };

export interface CaseRegistrationRequest {
  externalCaseId: string;
  reference: PaymentReferenceInput;
  assetCode: string;
  assetIssuer: string;
  target: string;
  capStroops: bigint;
  expectedOperationId?: string;
}

export type DuplicateReport = CaseRegistrationRequest & { original: PaymentReferenceInput };

export type CaseRegistrationResult =
  | {
      status: 'accepted';
      externalCaseId: string;
      canonicalKey: string;
      caseIdHex: string;
      operationId: string;
      amountStroops: bigint;
      capStroops: bigint;
    }
  | {
      status: 'duplicate_payment';
      externalCaseId: string;
      existingExternalCaseId: string;
      canonicalKey: string;
      caseIdHex: string;
      reason: string;
    }
  | {
      status: 'duplicate_external_id';
      externalCaseId: string;
      existingCanonicalKey: string;
      reason: string;
    }
  | {
      status: 'invalid_payment';
      externalCaseId: string;
      code: PaymentFailureCode;
      message: string;
    };

/** What `get_case` returns for the case the officers are asked to sign. */
export interface OnChainCase {
  caseIdHex: string;
  target: string;
  capStroops: bigint;
}

export type ExecutorPreSignCheckResult =
  | {
      approved: true;
      canonicalKey: string;
      caseIdHex: string;
      operationId: string;
      amountStroops: bigint;
    }
  | {
      approved: false;
      code: 'CASE_ID_MISMATCH' | 'TARGET_MISMATCH' | 'CAP_TOO_HIGH' | 'INVALID_PAYMENT';
      onChainCaseIdHex: string;
      expectedCaseIdHex?: string;
      paymentFailureCode?: PaymentFailureCode;
      message: string;
    };

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const DECIMAL_AMOUNT_REGEX = /^(\d+)(?:\.(\d{1,7}))?$/;
const UNSIGNED_INT_REGEX = /^\d+$/;
const STROOPS_PER_UNIT = 10_000_000n;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function decimalToStroops(decimalAmount: string): bigint | null {
  const match = DECIMAL_AMOUNT_REGEX.exec(decimalAmount.trim());
  if (!match) {
    return null;
  }
  const whole = BigInt(match[1] ?? '0');
  const fractional = BigInt((match[2] ?? '').padEnd(7, '0'));
  return whole * STROOPS_PER_UNIT + fractional;
}

export function normalizePaymentReference(input: PaymentReferenceInput): CanonicalPaymentReference {
  const networkPassphrase = input.networkPassphrase.trim();
  if (networkPassphrase.length === 0) {
    throw new Error('Invalid networkPassphrase: must be a non-empty string');
  }

  const rawTxHash = input.txHash.trim();
  if (!HEX_64_REGEX.test(rawTxHash)) {
    throw new Error(`Invalid txHash: expected 64 hex characters, got "${input.txHash}"`);
  }
  const txHash = rawTxHash.toLowerCase();

  if (!Number.isSafeInteger(input.operationIndex) || input.operationIndex < 0) {
    throw new Error(
      `Invalid operationIndex: expected non-negative integer, got ${String(input.operationIndex)}`,
    );
  }

  const networkIdHex = sha256Hex(networkPassphrase);
  const canonicalKey = `clawcap:payment-ref:v1:${networkIdHex}:${txHash}:${input.operationIndex}`;
  const caseIdHex = sha256Hex(`clawcap:case-id:v1:${canonicalKey}`);

  return {
    version: 'v1',
    networkPassphrase,
    networkIdHex,
    txHash,
    operationIndex: input.operationIndex,
    canonicalKey,
    caseIdHex,
  };
}

function failPayment(code: PaymentFailureCode, message: string): PaymentVerificationResult {
  return { ok: false, code, message };
}

export function verifyPaymentOperation(
  referenceInput: PaymentReferenceInput,
  tx: HorizonTransactionRecord,
  operations: readonly HorizonOperationRecord[],
  criteria: ExpectedPaymentCriteria,
): PaymentVerificationResult {
  let reference: CanonicalPaymentReference;
  try {
    reference = normalizePaymentReference(referenceInput);
  } catch (err) {
    return failPayment('INVALID_REFERENCE', err instanceof Error ? err.message : String(err));
  }

  if (criteria.requestedCapStroops <= 0n) {
    return failPayment('INVALID_CAP', 'Requested recovery cap must be strictly positive');
  }

  if (tx.hash.toLowerCase() !== reference.txHash) {
    return failPayment(
      'INVALID_REFERENCE',
      `Transaction hash mismatch: expected ${reference.txHash}, got ${tx.hash}`,
    );
  }

  if (!tx.successful) {
    return failPayment('TX_FAILED', `Transaction ${reference.txHash} did not succeed on-chain`);
  }

  const op = operations[reference.operationIndex];
  if (!op) {
    return failPayment(
      'OP_INDEX_OUT_OF_RANGE',
      `Operation index ${reference.operationIndex} out of range (transaction has ${operations.length} operation(s))`,
    );
  }

  if (op.transaction_hash.toLowerCase() !== reference.txHash || !op.transaction_successful) {
    return failPayment('TX_FAILED', `Operation ${op.id} does not belong to a successful transaction`);
  }

  if (criteria.expectedOperationId !== undefined && op.id !== criteria.expectedOperationId) {
    return failPayment(
      'OP_ID_MISMATCH',
      `Operation ID mismatch at index ${reference.operationIndex}: expected ${criteria.expectedOperationId}, got ${op.id}`,
    );
  }

  if (UNSIGNED_INT_REGEX.test(op.id)) {
    const encodedOpIndex1Based = BigInt(op.id) & 0xfffn;
    const expectedOpIndex1Based = BigInt(reference.operationIndex + 1);
    if (encodedOpIndex1Based !== expectedOpIndex1Based) {
      return failPayment(
        'OP_ID_MISMATCH',
        `Horizon operation ID ${op.id} encodes 1-based index ${encodedOpIndex1Based}, expected ${expectedOpIndex1Based}`,
      );
    }
  }

  if (op.type !== 'payment') {
    return failPayment(
      'NOT_A_PAYMENT',
      `Operation ${reference.operationIndex} has type "${op.type}", expected "payment"`,
    );
  }

  if (op.asset_code !== criteria.assetCode || op.asset_issuer !== criteria.assetIssuer) {
    return failPayment(
      'WRONG_ASSET',
      `Asset mismatch: expected ${criteria.assetCode}:${criteria.assetIssuer}, got ${op.asset_code ?? 'native'}:${op.asset_issuer ?? 'none'}`,
    );
  }

  if (op.to !== criteria.target) {
    return failPayment(
      'WRONG_RECIPIENT',
      `Recipient mismatch: expected ${criteria.target}, got ${op.to ?? 'missing'}`,
    );
  }

  const amountStroops = op.amount !== undefined ? decimalToStroops(op.amount) : null;
  if (amountStroops === null || amountStroops <= 0n) {
    return failPayment('INVALID_AMOUNT', `Invalid payment amount "${op.amount ?? ''}"`);
  }

  if (criteria.requestedCapStroops > amountStroops) {
    return failPayment(
      'CAP_EXCEEDS_PAYMENT',
      `Requested cap (${criteria.requestedCapStroops} stroops) exceeds payment amount (${amountStroops} stroops)`,
    );
  }

  return {
    ok: true,
    reference,
    operationId: op.id,
    from: op.from ?? '',
    to: op.to,
    assetCode: op.asset_code,
    assetIssuer: op.asset_issuer,
    amountStroops,
    ledger: tx.ledger,
  };
}

interface RegisteredCaseRecord {
  externalCaseId: string;
  canonicalKey: string;
  caseIdHex: string;
  operationId: string;
  amountStroops: bigint;
  capStroops: bigint;
}

export class PaymentCaseRegistry {
  private readonly byCanonicalKey = new Map<string, RegisteredCaseRecord>();
  private readonly byExternalCaseId = new Map<string, RegisteredCaseRecord>();

  constructor(private readonly lookup: PaymentLookup) {}

  private async verifyAgainstLookup(
    request: Omit<CaseRegistrationRequest, 'externalCaseId'>,
  ): Promise<PaymentVerificationResult> {
    let reference: CanonicalPaymentReference;
    try {
      reference = normalizePaymentReference(request.reference);
    } catch (err) {
      return failPayment('INVALID_REFERENCE', err instanceof Error ? err.message : String(err));
    }

    const bundle = await this.lookup(reference.txHash);
    if (!bundle) {
      return failPayment('TX_NOT_FOUND', `Transaction ${reference.txHash} was not found`);
    }

    return verifyPaymentOperation(request.reference, bundle.tx, bundle.operations, {
      assetCode: request.assetCode,
      assetIssuer: request.assetIssuer,
      target: request.target,
      requestedCapStroops: request.capStroops,
      expectedOperationId: request.expectedOperationId,
    });
  }

  private async pairProblem(request: Omit<DuplicateReport, 'externalCaseId'>): Promise<string | undefined> {
    if (!request.original || !request.reference) return 'Both payment references are required';
    const [first, second] = await Promise.all([
      this.verifyAgainstLookup({ ...request, reference: request.original, expectedOperationId: undefined }),
      this.verifyAgainstLookup(request),
    ]);
    if (!first.ok) return first.message;
    if (!second.ok) return second.message;
    if (first.reference.networkIdHex !== second.reference.networkIdHex ||
        !first.from || first.from !== second.from || first.amountStroops !== second.amountStroops) {
      return 'Payments must match on network, sender, recipient, asset and amount';
    }
    // Horizon operation IDs encode ledger, transaction and operation order. They exceed safe JS integers.
    if (!/^\d+$/.test(first.operationId) || !/^\d+$/.test(second.operationId) ||
        BigInt(first.operationId) >= BigInt(second.operationId)) {
      return 'Only the later payment can be recovered';
    }
  }

  async registerDuplicate(request: DuplicateReport): Promise<CaseRegistrationResult> {
    const message = await this.pairProblem(request);
    if (message) return { status: 'invalid_payment', externalCaseId: request.externalCaseId, code: 'INVALID_REFERENCE', message };
    return this.registerCase(request);
  }

  async signDuplicate(opened: OnChainCase, request: Omit<DuplicateReport, 'externalCaseId'>): Promise<ExecutorPreSignCheckResult> {
    const message = await this.pairProblem(request);
    if (message) return { approved: false, code: 'INVALID_PAYMENT', onChainCaseIdHex: opened.caseIdHex, message };
    return this.verifyBeforeExecutorSign(opened, request);
  }

  async registerCase(request: CaseRegistrationRequest): Promise<CaseRegistrationResult> {
    const externalCaseId = request.externalCaseId.trim();
    if (externalCaseId.length === 0) {
      return {
        status: 'invalid_payment',
        externalCaseId: request.externalCaseId,
        code: 'INVALID_REFERENCE',
        message: 'externalCaseId must be non-empty',
      };
    }

    const verification = await this.verifyAgainstLookup(request);
    if (!verification.ok) {
      return {
        status: 'invalid_payment',
        externalCaseId,
        code: verification.code,
        message: verification.message,
      };
    }

    const existingForPayment = this.byCanonicalKey.get(verification.reference.canonicalKey);
    if (existingForPayment) {
      return {
        status: 'duplicate_payment',
        externalCaseId,
        existingExternalCaseId: existingForPayment.externalCaseId,
        canonicalKey: existingForPayment.canonicalKey,
        caseIdHex: existingForPayment.caseIdHex,
        reason: `Payment ${verification.reference.txHash}#${verification.reference.operationIndex} is already bound to dossier "${existingForPayment.externalCaseId}"`,
      };
    }

    const existingForExternalId = this.byExternalCaseId.get(externalCaseId);
    if (existingForExternalId) {
      return {
        status: 'duplicate_external_id',
        externalCaseId,
        existingCanonicalKey: existingForExternalId.canonicalKey,
        reason: `Dossier ID "${externalCaseId}" is already bound to ${existingForExternalId.canonicalKey}`,
      };
    }

    const record: RegisteredCaseRecord = {
      externalCaseId,
      canonicalKey: verification.reference.canonicalKey,
      caseIdHex: verification.reference.caseIdHex,
      operationId: verification.operationId,
      amountStroops: verification.amountStroops,
      capStroops: request.capStroops,
    };
    this.byCanonicalKey.set(record.canonicalKey, record);
    this.byExternalCaseId.set(record.externalCaseId, record);

    return {
      status: 'accepted',
      externalCaseId: record.externalCaseId,
      canonicalKey: record.canonicalKey,
      caseIdHex: record.caseIdHex,
      operationId: record.operationId,
      amountStroops: record.amountStroops,
      capStroops: record.capStroops,
    };
  }

  /** Compares the live case with the payment: the contract's own signature request does not show target or cap. */
  async verifyBeforeExecutorSign(
    onChainCase: OnChainCase,
    request: Omit<CaseRegistrationRequest, 'externalCaseId'>,
  ): Promise<ExecutorPreSignCheckResult> {
    const normalizedOnChain = onChainCase.caseIdHex.trim().toLowerCase();
    const verification = await this.verifyAgainstLookup(request);
    if (!verification.ok) {
      return {
        approved: false,
        code: 'INVALID_PAYMENT',
        onChainCaseIdHex: normalizedOnChain,
        paymentFailureCode: verification.code,
        message: verification.message,
      };
    }

    if (normalizedOnChain !== verification.reference.caseIdHex) {
      return {
        approved: false,
        code: 'CASE_ID_MISMATCH',
        onChainCaseIdHex: normalizedOnChain,
        expectedCaseIdHex: verification.reference.caseIdHex,
        message: `On-chain case_id (${normalizedOnChain}) does not match canonical payment derivation (${verification.reference.caseIdHex})`,
      };
    }

    if (onChainCase.target !== request.target) {
      return {
        approved: false,
        code: 'TARGET_MISMATCH',
        onChainCaseIdHex: normalizedOnChain,
        message: `On-chain case targets ${onChainCase.target}, but the payment went to ${request.target}`,
      };
    }

    if (onChainCase.capStroops > request.capStroops) {
      return {
        approved: false,
        code: 'CAP_TOO_HIGH',
        onChainCaseIdHex: normalizedOnChain,
        message: `On-chain cap (${onChainCase.capStroops}) exceeds the agreed correction (${request.capStroops})`,
      };
    }

    return {
      approved: true,
      canonicalKey: verification.reference.canonicalKey,
      caseIdHex: verification.reference.caseIdHex,
      operationId: verification.operationId,
      amountStroops: verification.amountStroops,
    };
  }
}
