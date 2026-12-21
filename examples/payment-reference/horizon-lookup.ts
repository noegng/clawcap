import type {
  HorizonOperationRecord,
  HorizonTransactionBundle,
  HorizonTransactionRecord,
  PaymentLookup,
} from './payment-reference.js';

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseTransaction(raw: unknown): HorizonTransactionRecord {
  if (
    !isRecord(raw) ||
    typeof raw.hash !== 'string' ||
    typeof raw.ledger !== 'number' ||
    typeof raw.successful !== 'boolean'
  ) {
    throw new Error('Unexpected Horizon transaction payload shape');
  }
  return {
    hash: raw.hash,
    ledger: raw.ledger,
    successful: raw.successful,
  };
}

function parseOperations(raw: unknown): HorizonOperationRecord[] {
  if (!isRecord(raw) || !isRecord(raw._embedded) || !Array.isArray(raw._embedded.records)) {
    throw new Error('Unexpected Horizon operations payload shape');
  }
  const records: HorizonOperationRecord[] = [];
  for (const item of raw._embedded.records) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      typeof item.type !== 'string' ||
      typeof item.transaction_hash !== 'string' ||
      typeof item.transaction_successful !== 'boolean'
    ) {
      throw new Error('Unexpected Horizon operation record shape');
    }
    records.push({
      id: item.id,
      type: item.type,
      transaction_hash: item.transaction_hash,
      transaction_successful: item.transaction_successful,
      asset_type: typeof item.asset_type === 'string' ? item.asset_type : undefined,
      asset_code: typeof item.asset_code === 'string' ? item.asset_code : undefined,
      asset_issuer: typeof item.asset_issuer === 'string' ? item.asset_issuer : undefined,
      from: typeof item.from === 'string' ? item.from : undefined,
      to: typeof item.to === 'string' ? item.to : undefined,
      amount: typeof item.amount === 'string' ? item.amount : undefined,
    });
  }
  return records;
}

/**
 * Read-only Horizon lookup (HTTP GET only, no keys, no transactions).
 */
export function createHorizonLookup(
  horizonUrl: string,
  fetchImpl: typeof fetch = fetch,
): PaymentLookup {
  const baseUrl = horizonUrl.replace(/\/+$/, '');

  return async (txHash: string): Promise<HorizonTransactionBundle | null> => {
    const normalized = txHash.trim().toLowerCase();
    if (!HEX_64_REGEX.test(normalized)) {
      return null;
    }

    const txRes = await fetchImpl(`${baseUrl}/transactions/${normalized}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (txRes.status === 404) {
      return null;
    }
    if (!txRes.ok) {
      throw new Error(`Horizon GET transaction failed: HTTP ${txRes.status}`);
    }
    const tx = parseTransaction(await txRes.json());

    const opsRes = await fetchImpl(
      `${baseUrl}/transactions/${normalized}/operations?limit=200&order=asc`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
    );
    if (!opsRes.ok) {
      throw new Error(`Horizon GET operations failed: HTTP ${opsRes.status}`);
    }
    const operations = parseOperations(await opsRes.json());

    return { tx, operations };
  };
}
