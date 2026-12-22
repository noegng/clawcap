// Read-only access to Stellar testnet for the verification scripts. No key, nothing submitted.
import crypto from 'node:crypto';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  CASE_ALREADY_EXISTS_ERROR_CODE,
  CASE_EXPIRED_ERROR_CODE,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  extractContractErrorCode,
  findInvocationProblem,
  getAssetBalanceStroops,
  type ExpectedInvocation,
  type HorizonAccountLike,
  type HorizonOperationLike,
} from './verify-core.js';
import { hasValidAuthorization, isContractRefusal } from './receipt-xdr.js';

/** SHA-256 of the Wasm built from this repository, as printed by `stellar contract build`. */
export const CLAWCAP_WASM_SHA256 = '8a7515760b44d4a746e46c9c22f0da6bdbb9ff5e1f19d0a683c77d0330a2b19e';

/** The public RPC answers "preflight queue full; retry later" with this code when it is busy. */
const RPC_QUEUE_FULL = -32004;

/** Public addresses and limits every ClawCap deployment record provides. */
export interface DeployedClawCap {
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
}

export interface Limits {
  maxCaseCap: string;
  maxWindowCap: string;
  windowLedgers: number;
}

export interface LiveCase {
  target: string;
  cap: bigint;
  used: bigint;
  expiry_ledger: number;
}

export interface OpenCase {
  caseIdHex: string;
  cap: bigint;
  expiryLedger: number;
}

const bytes = (hex: string): xdr.ScVal => nativeToScVal(Buffer.from(hex, 'hex'), { type: 'bytes' });
const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: 'i128' });

export class DeploymentReader {
  private readonly horizon: Horizon.Server;
  private readonly rpcServer: rpc.Server;
  private readonly clawcap: Contract;

  constructor(private readonly deployed: DeployedClawCap) {
    this.horizon = new Horizon.Server(deployed.horizonUrl);
    this.rpcServer = new rpc.Server(deployed.rpcUrl);
    this.clawcap = new Contract(deployed.clawcapContractId);
  }

  private async simulate(source: string, operation: xdr.Operation): Promise<rpc.Api.SimulateTransactionResponse> {
    const tx = new TransactionBuilder(new Account(source, '0'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.rpcServer.simulateTransaction(tx);
      } catch (err) {
        const busy = (err as { code?: number } | null)?.code === RPC_QUEUE_FULL;
        if (!busy || attempt === 4) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }

  private async read(contract: Contract, method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    const sim = await this.simulate(this.deployed.holderPublicKey, contract.call(method, ...args));
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error(`${method}() failed: ${'error' in sim ? sim.error : 'no result'}`);
    }
    return scValToNative(sim.result.retval);
  }

  async account(id: string): Promise<HorizonAccountLike> {
    return (await this.horizon.loadAccount(id)) as unknown as HorizonAccountLike;
  }

  async holderBalance(): Promise<bigint | null> {
    const { holderPublicKey, assetCode, issuerPublicKey } = this.deployed;
    return getAssetBalanceStroops(await this.account(holderPublicKey), assetCode, issuerPublicKey);
  }

  async operations(hash: string): Promise<HorizonOperationLike[]> {
    const page = await this.horizon.operations().forTransaction(hash).call();
    return page.records as unknown as HorizonOperationLike[];
  }

  /**
   * A refused call must have been stopped by the contract itself (not by a missing resource or fee), and a call that
   * needs two officers must carry a valid signature from the second one.
   */
  private async assertEnvelope(hash: string, successful: boolean, coSigner?: string): Promise<void> {
    const tx = await this.horizon.transactions().transaction(hash).call();
    if (!successful && !isContractRefusal(tx.result_xdr)) throw new Error(`${hash}: not refused by the contract`);
    if (coSigner && !hasValidAuthorization(tx.envelope_xdr, coSigner, Networks.TESTNET)) {
      throw new Error(`${hash}: no valid signature from ${coSigner}`);
    }
  }

  async signatureCount(hash: string): Promise<number> {
    return (await this.horizon.transactions().transaction(hash).call()).signatures.length;
  }

  getCase(caseIdHex: string): Promise<LiveCase> {
    return this.read(this.clawcap, 'get_case', bytes(caseIdHex)) as Promise<LiveCase>;
  }

  /** The issuer is locked, ClawCap administers the asset, and it runs the published code with the published limits. */
  async assertPublishedDeployment(limits: Limits): Promise<void> {
    const { deployed } = this;
    const [issuer, admin, wasm, config] = await Promise.all([
      this.account(deployed.issuerPublicKey),
      this.read(new Contract(deployed.sacContractId), 'admin'),
      this.rpcServer.getContractWasmByContractId(deployed.clawcapContractId),
      this.read(this.clawcap, 'get_config') as Promise<Record<string, unknown>>,
    ]);
    const lock = checkIssuerLocked(issuer);
    if (!lock.locked) throw new Error(lock.reason);
    if (admin !== deployed.clawcapContractId) throw new Error(`asset administrator is ${String(admin)}`);
    const wasmHash = crypto.createHash('sha256').update(wasm).digest('hex');
    if (wasmHash !== CLAWCAP_WASM_SHA256) throw new Error(`unexpected contract code ${wasmHash}`);

    const expected: Record<string, string> = {
      sac: deployed.sacContractId,
      opener: deployed.openerPublicKey,
      executor_a: deployed.executorAPublicKey,
      executor_b: deployed.executorBPublicKey,
      max_case_cap: limits.maxCaseCap,
      max_window_cap: limits.maxWindowCap,
      window_ledgers: String(limits.windowLedgers),
    };
    for (const [key, value] of Object.entries(expected)) {
      if (String(config[key]) !== value) throw new Error(`get_config().${key} is ${String(config[key])}`);
    }
  }

  private async assertInvocation(
    hash: string,
    method: string,
    args: xdr.ScVal[],
    expected: Omit<ExpectedInvocation, 'call'>,
  ): Promise<void> {
    const call = [
      new Address(this.deployed.clawcapContractId).toScVal(),
      xdr.ScVal.scvSymbol(method),
      ...args,
    ].map((value) => value.toXDR('base64'));
    const [operations] = await Promise.all([
      this.operations(hash),
      this.assertEnvelope(hash, expected.successful, method === 'execute_clawback' ? this.deployed.executorBPublicKey : undefined),
    ]);
    const problem = findInvocationProblem(operations, { ...expected, call });
    if (problem) throw new Error(`${method} ${hash}: ${problem}`);
  }

  private openCaseArgs(openCase: OpenCase): xdr.ScVal[] {
    return [
      bytes(openCase.caseIdHex),
      new Address(this.deployed.holderPublicKey).toScVal(),
      i128(openCase.cap),
      nativeToScVal(openCase.expiryLedger, { type: 'u32' }),
    ];
  }

  assertOpenCase(hash: string, openCase: OpenCase & { successful: boolean }): Promise<void> {
    return this.assertInvocation(hash, 'open_case', this.openCaseArgs(openCase), {
      source: this.deployed.openerPublicKey,
      successful: openCase.successful,
    });
  }

  /** A failed `open_case` on this contract signed by `source`, for this holder, whatever its case ID. */
  async assertOpenCaseRefusedFrom(hash: string, source: string): Promise<void> {
    const [[op, ...rest]] = await Promise.all([this.operations(hash), this.assertEnvelope(hash, false)]);
    const call = (op?.parameters ?? []).map((parameter) => parameter.value);
    const expected = [
      new Address(this.deployed.clawcapContractId).toScVal(),
      xdr.ScVal.scvSymbol('open_case'),
    ].map((value) => value.toXDR('base64'));
    const holder = new Address(this.deployed.holderPublicKey).toScVal().toXDR('base64');
    if (
      !op || rest.length > 0 || op.type !== 'invoke_host_function' || op.transaction_successful !== false ||
      op.source_account !== source || call[0] !== expected[0] || call[1] !== expected[1] || call[3] !== holder
    ) {
      throw new Error(`open_case ${hash}: not a refused call by ${source}`);
    }
  }

  assertClawback(
    hash: string,
    clawback: { caseIdHex: string; amount: bigint; successful: boolean },
  ): Promise<void> {
    const { executorAPublicKey, assetCode, issuerPublicKey, holderPublicKey } = this.deployed;
    const { amount, successful } = clawback;
    return this.assertInvocation(hash, 'execute_clawback', [bytes(clawback.caseIdHex), i128(amount)], {
      source: executorAPublicKey,
      successful,
      clawback: successful
        ? { assetCode, assetIssuer: issuerPublicKey, from: holderPublicKey, amountStroops: amount }
        : undefined,
    });
  }

  /**
   * Asks the live contract for `amount` more on this case and requires the cap refusal,
   * or the expiry refusal once the case is past its last ledger.
   */
  async assertClawbackRefusedNow(caseIdHex: string, amount: bigint): Promise<string> {
    const [{ expiry_ledger }, { sequence }] = await Promise.all([
      this.getCase(caseIdHex),
      this.rpcServer.getLatestLedger(),
    ]);
    const expired = sequence > expiry_ledger;
    const operation = this.clawcap.call('execute_clawback', bytes(caseIdHex), i128(amount));
    await this.assertRefusedNow(
      this.deployed.executorAPublicKey,
      operation,
      expired ? CASE_EXPIRED_ERROR_CODE : EXCEEDS_CASE_CAP_ERROR_CODE,
    );
    return expired ? 'Error(Contract, #8) [CaseExpired]' : 'Error(Contract, #11) [ExceedsCaseCap]';
  }

  /** Asks again for a case ID already in use. The expiry is moved ahead: the contract checks it before the ID. */
  async assertCaseIdRefusedNow(openCase: OpenCase): Promise<void> {
    const { sequence } = await this.rpcServer.getLatestLedger();
    const operation = this.clawcap.call('open_case', ...this.openCaseArgs({ ...openCase, expiryLedger: sequence + 17_280 }));
    return this.assertRefusedNow(this.deployed.openerPublicKey, operation, CASE_ALREADY_EXISTS_ERROR_CODE);
  }

  private async assertRefusedNow(source: string, operation: xdr.Operation, errorCode: number): Promise<void> {
    const sim = await this.simulate(source, operation);
    if (rpc.Api.isSimulationSuccess(sim)) throw new Error('the live contract would accept this call');
    if (extractContractErrorCode(sim) !== errorCode) {
      throw new Error(`expected Error(Contract, #${errorCode}), got ${sim.error}`);
    }
  }
}

export type Check = readonly [name: string, run: () => Promise<string>];

/** The RPC client rejects with plain objects, for example `{ code, message }`. */
function describeReason(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  return typeof reason === 'string' ? reason : JSON.stringify(reason);
}

/** Runs the checks together, prints them in order and exits with 1 if any fails. */
export async function runAndReport(title: string, checks: readonly Check[]): Promise<void> {
  const outcomes = await Promise.allSettled(checks.map(([, run]) => run()));
  console.log(`\n=== ${title} ===\n`);
  outcomes.forEach((outcome, i) => {
    const passed = outcome.status === 'fulfilled';
    const reason: unknown = passed ? outcome.value : outcome.reason;
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${checks[i]![0]}`);
    console.log(`       ${describeReason(reason)}`);
  });
  const failed = outcomes.filter((outcome) => outcome.status === 'rejected').length;
  console.log(`\nSummary: ${checks.length - failed}/${checks.length} checks passed.\n`);
  if (failed > 0) process.exitCode = 1;
}
