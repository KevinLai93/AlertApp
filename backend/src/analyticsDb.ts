import pg from 'pg';
import type { BinanceGridSnapshotItem } from './types.js';

const { Pool } = pg;

export class AnalyticsDb {
  private pool: pg.Pool | null = null;
  private initialized = false;

  constructor(private connectionString?: string) {
    const conn =
      connectionString ??
      process.env.ANALYTICS_PG_URL ??
      (process.env.ANALYTICS_DB_HOST
        ? `postgresql://${encodeURIComponent(process.env.ANALYTICS_DB_USER || 'binance_analyst')}:${encodeURIComponent(
            process.env.ANALYTICS_DB_PASSWORD || ''
          )}@${process.env.ANALYTICS_DB_HOST}:${process.env.ANALYTICS_DB_PORT || '5433'}/${
            process.env.ANALYTICS_DB_NAME || 'binance_analytics'
          }`
        : undefined);

    if (conn) {
      this.pool = new Pool({ connectionString: conn, max: 5 });
    }
  }

  isConfigured(): boolean {
    return this.pool !== null;
  }

  async init(): Promise<void> {
    if (!this.pool || this.initialized) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS capture_batches (
        id TEXT PRIMARY KEY,
        captured_at TIMESTAMPTZ NOT NULL,
        source TEXT NOT NULL DEFAULT 'hourly',
        total_matched_profit NUMERIC(18, 6) NOT NULL DEFAULT 0,
        total_profit NUMERIC(18, 6) NOT NULL DEFAULT 0,
        total_unmatched_profit NUMERIC(18, 6) NOT NULL DEFAULT 0,
        grid_count INTEGER NOT NULL DEFAULT 0,
        raw_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS grid_observations (
        id BIGSERIAL PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES capture_batches(id) ON DELETE CASCADE,
        captured_at TIMESTAMPTZ NOT NULL,
        grid_key TEXT NOT NULL,
        strategy_id TEXT,
        symbol TEXT NOT NULL,
        contract TEXT NOT NULL,
        price_range TEXT,
        low_price NUMERIC(18, 8),
        high_price NUMERIC(18, 8),
        start_price NUMERIC(18, 8),
        current_price NUMERIC(18, 8),
        liquidation_price NUMERIC(18, 8),
        invested_margin NUMERIC(18, 6),
        total_profit NUMERIC(18, 6),
        funding_fee NUMERIC(18, 6),
        matched_profit NUMERIC(18, 6),
        unmatched_profit NUMERIC(18, 6),
        position_qty TEXT,
        position_percent NUMERIC(8, 2),
        vs_start_percent NUMERIC(8, 2),
        risk_value NUMERIC(10, 4),
        risk_text TEXT,
        raw_json JSONB NOT NULL DEFAULT '{}'::jsonb
      );

      CREATE INDEX IF NOT EXISTS idx_grid_obs_captured_at ON grid_observations (captured_at DESC);
      CREATE INDEX IF NOT EXISTS idx_grid_obs_symbol_time ON grid_observations (symbol, captured_at DESC);
      CREATE INDEX IF NOT EXISTS idx_grid_obs_strategy_time ON grid_observations (strategy_id, captured_at DESC);

      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS created_time TEXT;
      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS margin_mode TEXT;
      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS matched_count INTEGER;
      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS running_duration TEXT;
      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS tp_sl_text TEXT;
      ALTER TABLE grid_observations ADD COLUMN IF NOT EXISTS status_text TEXT;
    `);
    this.initialized = true;
  }

  async recordBatch(input: {
    batchId: string;
    capturedAt: string;
    source?: string;
    grids: BinanceGridSnapshotItem[];
  }): Promise<void> {
    if (!this.pool) return;
    await this.init();

    const totalMatched = input.grids.reduce((s, g) => s + (Number(g.matchedProfit) || 0), 0);
    const totalProfit = input.grids.reduce((s, g) => s + (Number(g.totalProfit) || 0), 0);
    const totalUnmatched = input.grids.reduce((s, g) => s + (Number(g.unmatchedProfit) || 0), 0);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO capture_batches (
          id, captured_at, source, total_matched_profit, total_profit, total_unmatched_profit, grid_count, raw_payload
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
        ON CONFLICT (id) DO NOTHING`,
        [
          input.batchId,
          input.capturedAt,
          input.source ?? 'hourly',
          totalMatched,
          totalProfit,
          totalUnmatched,
          input.grids.length,
          JSON.stringify(input.grids),
        ]
      );

      for (const g of input.grids) {
        const symbol = g.symbol || g.contract.split(/\s+/)[0] || 'UNKNOWN';
        const gridKey = g.id || `${symbol}_${g.priceRange || 'default'}`;
        await client.query(
          `INSERT INTO grid_observations (
            batch_id, captured_at, grid_key, strategy_id, symbol, contract,
            price_range, low_price, high_price, start_price, current_price, liquidation_price,
            invested_margin, total_profit, funding_fee, matched_profit, unmatched_profit,
            position_qty, position_percent, vs_start_percent, risk_value, risk_text,
            created_time, margin_mode, matched_count, running_duration, tp_sl_text, status_text, raw_json
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12,
            $13, $14, $15, $16, $17,
            $18, $19, $20, $21, $22,
            $23, $24, $25, $26, $27, $28, $29::jsonb
          )`,
          [
            input.batchId,
            input.capturedAt,
            gridKey,
            g.strategyId ?? null,
            symbol,
            g.contract,
            g.priceRange ?? null,
            g.lowPrice ?? null,
            g.highPrice ?? null,
            g.startPrice ?? null,
            g.currentPrice ?? null,
            g.liquidationPrice ?? null,
            g.investedMargin ?? null,
            g.totalProfit ?? null,
            g.fundingFee ?? null,
            g.matchedProfit ?? null,
            g.unmatchedProfit ?? null,
            g.positionQty ?? null,
            g.positionPercent ?? null,
            g.vsStartPercent ?? null,
            g.riskValue ?? null,
            g.riskText ?? null,
            g.createdTime ?? null,
            g.marginMode ?? null,
            g.matchedCount ?? null,
            g.runningDuration ?? null,
            g.tpSlText ?? null,
            g.statusText ?? null,
            JSON.stringify(g),
          ]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getStatus(): Promise<{
    connected: boolean;
    batchCount: number;
    observationCount: number;
    error?: string;
  }> {
    if (!this.pool) {
      return { connected: false, batchCount: 0, observationCount: 0, error: 'ANALYTICS_PG_URL not configured' };
    }
    try {
      await this.init();
      const b = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM capture_batches');
      const o = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM grid_observations');
      return {
        connected: true,
        batchCount: b.rows[0]?.cnt ?? 0,
        observationCount: o.rows[0]?.cnt ?? 0,
      };
    } catch (err) {
      return {
        connected: false,
        batchCount: 0,
        observationCount: 0,
        error: err instanceof Error ? err.message : 'Connection failed',
      };
    }
  }

  async listObservations(filters: {
    symbol?: string;
    strategyId?: string;
    from?: string;
    to?: string;
    limit?: number;
  } = {}): Promise<Record<string, unknown>[]> {
    if (!this.pool) return [];
    await this.init();

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.symbol) {
      params.push(filters.symbol.toUpperCase());
      conditions.push(`symbol = $${params.length}`);
    }
    if (filters.strategyId) {
      params.push(filters.strategyId);
      conditions.push(`strategy_id = $${params.length}`);
    }
    if (filters.from) {
      params.push(filters.from);
      conditions.push(`captured_at >= $${params.length}::timestamptz`);
    }
    if (filters.to) {
      params.push(filters.to);
      conditions.push(`captured_at <= $${params.length}::timestamptz`);
    }

    const limit = Math.min(filters.limit ?? 200, 2000);
    params.push(limit);

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT id, batch_id, captured_at, grid_key, strategy_id, symbol, contract,
              price_range, low_price, high_price, start_price, current_price, liquidation_price,
              invested_margin, total_profit, funding_fee, matched_profit, unmatched_profit,
              position_qty, position_percent, vs_start_percent, risk_value, risk_text,
              created_time, margin_mode, matched_count, running_duration, tp_sl_text, status_text
       FROM grid_observations
       ${whereClause}
       ORDER BY captured_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows;
  }

  async listBatches(limit = 100): Promise<Record<string, unknown>[]> {
    if (!this.pool) return [];
    await this.init();
    const res = await this.pool.query(
      `SELECT id, captured_at, source, total_matched_profit, total_profit, total_unmatched_profit, grid_count
       FROM capture_batches
       ORDER BY captured_at DESC
       LIMIT $1`,
      [Math.min(limit, 500)]
    );
    return res.rows;
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
    }
  }
}

