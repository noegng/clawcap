import type { HorizonTransactionBundle, PaymentLookup } from './payment-reference.js';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

// Public addresses from deployments/testnet.json (no secrets).
export const BONUSD_ASSET = {
  code: 'BONUSD',
  issuer: 'GA5X5NT5BKE2D2BL66Z4E7IXDL2VIWGVOARCPSXS46T7HTXJLOMXX6GY',
} as const;

export const UNCAPUSD_ASSET = {
  code: 'UNCAPUSD',
  issuer: 'GD4GI6RAIP3VIPIXSC4GZ3HSOVVEA2NXI6Z5K7KBWDKZSLGXLEI3VF46',
} as const;

export const KOFI_HOLDER = 'GDLE3TTGSTIWSDKFHD4BWOIS6IQPYNEQAJV5YVWNWB7JKIOPI2GY7CR2';
export const OTHER_HOLDER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

// Snapshot of real public Stellar testnet transactions (verifiable live on horizon-testnet.stellar.org).
export const PUBLIC_BONUSD_PAYMENT_TX_HASH =
  '996a1edc41b30a0d8707e6d1f54444a85f14bf9caf3acd4f5bf94a4786976e21';
export const PUBLIC_BONUSD_PAYMENT_OP_ID = '27302265287098369';

export const PUBLIC_UNCAPUSD_PAYMENT_TX_HASH =
  '2789cbde54487285d241cf9e85b162ddc14163ea18c585f64beaa190f3497703';
export const PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH =
  '9d0f2efad068c1a2e08e692c1ad902dfc9cf440d3a602bdcdc3376614ba4b930';

// Explicit synthetic fixtures for multi-operation and negative test scenarios.
export const BATCH_TX_HASH = '11'.repeat(32);
export const SECOND_PAYMENT_TX_HASH = '22'.repeat(32);
export const FAILED_TX_HASH = '33'.repeat(32);

function makeStellarToid(ledger: number, txOrder: number, opIndex0Based: number): string {
  const toid =
    (BigInt(ledger) << 32n) | (BigInt(txOrder) << 12n) | BigInt(opIndex0Based + 1);
  return toid.toString();
}

export const EXPLICIT_FIXTURES: Readonly<Record<string, HorizonTransactionBundle>> = {
  // Real public testnet BONUSD payment to Kofi (ledger 6356804, 500 BONUSD).
  [PUBLIC_BONUSD_PAYMENT_TX_HASH]: {
    tx: {
      hash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
      ledger: 6356804,
      successful: true,
    },
    operations: [
      {
        id: PUBLIC_BONUSD_PAYMENT_OP_ID,
        type: 'payment',
        transaction_hash: PUBLIC_BONUSD_PAYMENT_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
        from: BONUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '500.0000000',
      },
    ],
  },

  // Real public testnet UNCAPUSD payment (wrong asset relative to BONUSD).
  [PUBLIC_UNCAPUSD_PAYMENT_TX_HASH]: {
    tx: {
      hash: PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
      ledger: 6356820,
      successful: true,
    },
    operations: [
      {
        id: '27302334006575105',
        type: 'payment',
        transaction_hash: PUBLIC_UNCAPUSD_PAYMENT_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: UNCAPUSD_ASSET.code,
        asset_issuer: UNCAPUSD_ASSET.issuer,
        from: UNCAPUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '500.0000000',
      },
    ],
  },

  // Real public testnet UNCAPUSD clawback (not a payment operation).
  [PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH]: {
    tx: {
      hash: PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
      ledger: 6356821,
      successful: true,
    },
    operations: [
      {
        id: '27302338301542401',
        type: 'clawback',
        transaction_hash: PUBLIC_UNCAPUSD_CLAWBACK_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: UNCAPUSD_ASSET.code,
        asset_issuer: UNCAPUSD_ASSET.issuer,
        from: KOFI_HOLDER,
        amount: '101.0000000',
      },
    ],
  },

  // Synthetic batch payroll transaction containing two valid BONUSD payments + one non-payment op.
  [BATCH_TX_HASH]: {
    tx: {
      hash: BATCH_TX_HASH,
      ledger: 6400001,
      successful: true,
    },
    operations: [
      {
        id: makeStellarToid(6400001, 1, 0),
        type: 'payment',
        transaction_hash: BATCH_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
        from: BONUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '400.0000000',
      },
      {
        id: makeStellarToid(6400001, 1, 1),
        type: 'payment',
        transaction_hash: BATCH_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
        from: BONUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '100.0000000',
      },
      {
        id: makeStellarToid(6400001, 1, 2),
        type: 'change_trust',
        transaction_hash: BATCH_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
      },
    ],
  },

  // Synthetic second separate transaction with a valid 100 BONUSD payment.
  [SECOND_PAYMENT_TX_HASH]: {
    tx: {
      hash: SECOND_PAYMENT_TX_HASH,
      ledger: 6400002,
      successful: true,
    },
    operations: [
      {
        id: makeStellarToid(6400002, 1, 0),
        type: 'payment',
        transaction_hash: SECOND_PAYMENT_TX_HASH,
        transaction_successful: true,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
        from: BONUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '100.0000000',
      },
    ],
  },

  // Synthetic failed transaction (must never be accepted as a payment reference).
  [FAILED_TX_HASH]: {
    tx: {
      hash: FAILED_TX_HASH,
      ledger: 6400003,
      successful: false,
    },
    operations: [
      {
        id: makeStellarToid(6400003, 1, 0),
        type: 'payment',
        transaction_hash: FAILED_TX_HASH,
        transaction_successful: false,
        asset_type: 'credit_alphanum12',
        asset_code: BONUSD_ASSET.code,
        asset_issuer: BONUSD_ASSET.issuer,
        from: BONUSD_ASSET.issuer,
        to: KOFI_HOLDER,
        amount: '100.0000000',
      },
    ],
  },
};

export function createFixtureLookup(
  dataset: Readonly<Record<string, HorizonTransactionBundle>> = EXPLICIT_FIXTURES,
): PaymentLookup {
  return async (txHash: string): Promise<HorizonTransactionBundle | null> => {
    const normalized = txHash.trim().toLowerCase();
    return dataset[normalized] ?? null;
  };
}
