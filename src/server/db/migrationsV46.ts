import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V46: Persistent local cache for Civitai Buzz ledger transactions
 * and account balance / pool forecast snapshots powering the Buzz workspace tab.
 */
export const migrationsV46: SchemaMigration[] = [
  {
    version: 46,
    name: 'civitai_buzz_ledger_and_snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_buzz_transactions (
        tx_key TEXT PRIMARY KEY,
        tx_date TEXT NOT NULL,
        tx_day TEXT NOT NULL,
        tx_type_code INTEGER NOT NULL,
        tx_type_name TEXT NOT NULL,
        category TEXT NOT NULL,
        direction TEXT NOT NULL,
        amount INTEGER NOT NULL,
        account_type TEXT NOT NULL,
        entity_type TEXT,
        entity_id INTEGER,
        entity_url TEXT,
        counterparty TEXT,
        description TEXT,
        external_tx_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_buzz_tx_date
        ON civitai_buzz_transactions(tx_date DESC);

      CREATE INDEX IF NOT EXISTS idx_civitai_buzz_tx_day_dir
        ON civitai_buzz_transactions(tx_day DESC, direction, account_type);

      CREATE INDEX IF NOT EXISTS idx_civitai_buzz_tx_category
        ON civitai_buzz_transactions(category, tx_day DESC);

      CREATE TABLE IF NOT EXISTS civitai_buzz_account_state (
        singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
        balances_json TEXT,
        pool_forecast_json TEXT,
        multipliers_json TEXT,
        last_synced_at TEXT,
        backfill_start_date TEXT,
        newest_tx_date TEXT,
        oldest_tx_date TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
];
