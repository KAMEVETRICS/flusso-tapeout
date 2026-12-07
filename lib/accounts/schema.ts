// Accounts, workspaces, publishers, API keys, paid campaign orders and their checks (spec §6.1, §6.10).
// Created in code, like lib/db.ts does for campaigns. Wallet addresses are stored in lowercase.
import { ensureCampaignSchema, ensureSchema } from "../db";

const ACCOUNT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    wallet text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash text PRIMARY KEY,
    wallet text NOT NULL REFERENCES users(wallet) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS login_nonces (
    nonce text PRIMARY KEY,
    expires_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workspaces (
    id text PRIMARY KEY,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('individual', 'team')),
    owner_wallet text NOT NULL REFERENCES users(wallet),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    wallet text NOT NULL REFERENCES users(wallet),
    role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, wallet)
  )`,
  `CREATE INDEX IF NOT EXISTS workspace_members_wallet_idx ON workspace_members (wallet)`,
  `CREATE TABLE IF NOT EXISTS invites (
    token_hash text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('admin', 'member')),
    created_by text NOT NULL,
    expires_at timestamptz NOT NULL,
    used_by text,
    used_at timestamptz
  )`,
  `CREATE TABLE IF NOT EXISTS publishers (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('brand', 'creator')),
    name text NOT NULL,
    website text,
    x_handle text,
    authority_wallet text NOT NULL,
    limits jsonb NOT NULL,
    stale_days integer NOT NULL DEFAULT 30 CHECK (stale_days BETWEEN 1 AND 3650),
    keeper text,
    home_circuit_id text,
    rule_circuit_id text,
    site_name text,
    site_open boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  // A rule change waiting for the authority's signature; the withdrawal of the circuit; and the lease
  // that keeps chain changes to one publisher one at a time.
  `ALTER TABLE publishers ADD COLUMN IF NOT EXISTS pending_limits jsonb`,
  `ALTER TABLE publishers ADD COLUMN IF NOT EXISTS pending_rule_circuit_id text`,
  `ALTER TABLE publishers ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz`,
  `ALTER TABLE publishers ADD COLUMN IF NOT EXISTS lock_token text`,
  `ALTER TABLE publishers ADD COLUMN IF NOT EXISTS lock_until timestamptz`,
  `CREATE INDEX IF NOT EXISTS publishers_workspace_idx ON publishers (workspace_id)`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name text NOT NULL,
    key_hash text NOT NULL UNIQUE,
    publisher_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
  )`,
  // id is the campaign's UUID. checks_from_block is the block from which the worker reads the
  // keeper's history for this campaign (stored before its first check).
  `CREATE TABLE IF NOT EXISTS campaign_orders (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id),
    publisher_id text NOT NULL REFERENCES publishers(id),
    subject text NOT NULL,
    brief jsonb NOT NULL,
    submitted_by text NOT NULL,
    fee_atomic numeric NOT NULL,
    requirements jsonb NOT NULL,
    payment_nonce text NOT NULL UNIQUE,
    payer text,
    payment_tx text,
    status text NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz,
    first_failure_at timestamptz,
    error text,
    receipt_url text,
    refund_tx text,
    checks_from_block numeric,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS checks_from_block numeric`,
  // The receipt seal (finishReceipt) transaction: the verifier reads the Receipt event from it.
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS receipt_seal_tx text`,
  // A quote has no payment yet: the nonce is claimed (once, uniquely) when a payment arrives, and the
  // payment itself is kept so a settlement left unanswered can be confirmed on chain later.
  `ALTER TABLE campaign_orders ALTER COLUMN payment_nonce DROP NOT NULL`,
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS payment jsonb`,
  // The publisher's limits when the campaign's checks began: the rule the keeper pinned for it.
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS rule_limits jsonb`,
  // The worker's lease on an order while it processes it.
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS lease_token text`,
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS lease_until timestamptz`,
  // The publish time the receipt states, fixed at the first attempt so every retry renders the same bytes.
  `ALTER TABLE campaign_orders ADD COLUMN IF NOT EXISTS receipt_published_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS campaign_orders_workspace_idx ON campaign_orders (workspace_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS campaign_orders_due_idx ON campaign_orders (status, next_attempt_at)`,
  `CREATE TABLE IF NOT EXISTS campaign_checks (
    campaign_id text NOT NULL REFERENCES campaign_orders(id) ON DELETE CASCADE,
    attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 4),
    measurements jsonb NOT NULL,
    input_bits integer NOT NULL,
    decision text NOT NULL CHECK (decision IN ('PUBLISH', 'REPAIR', 'STRIP', 'HOLD')),
    flags jsonb NOT NULL,
    tx_hash text NOT NULL,
    action text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (campaign_id, attempt)
  )`,
  `CREATE TABLE IF NOT EXISTS activity_log (
    id bigserial PRIMARY KEY,
    workspace_id text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS activity_log_workspace_idx ON activity_log (workspace_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS okb_spend (
    day date PRIMARY KEY,
    wei numeric NOT NULL DEFAULT 0
  )`,
  `ALTER TABLE campaign_runs ADD COLUMN IF NOT EXISTS workspace_id text`,
  // Rule circuits Flusso taped out with setLimits, reused by every publisher asking for the same limits.
  `CREATE TABLE IF NOT EXISTS rule_circuits (
    processor text NOT NULL,
    limits_key text NOT NULL,
    circuit_id numeric NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (processor, limits_key)
  )`,
  // The operator wallet's send lock and the next nonce it hands out (lib/chain/send-lock.ts).
  `CREATE TABLE IF NOT EXISTS chain_sender (
    address text PRIMARY KEY,
    holder text,
    until timestamptz,
    next_nonce bigint
  )`,
  // Daily uses of features that spend model money with no payment (lib/quota.ts); actor "*" is everyone.
  `CREATE TABLE IF NOT EXISTS spend_quotas (
    name text NOT NULL,
    actor text NOT NULL,
    day date NOT NULL,
    used integer NOT NULL,
    PRIMARY KEY (name, actor, day)
  )`
];

export async function ensureAccountSchema(): Promise<void> {
  await ensureCampaignSchema();
  await ensureSchema("accounts", ACCOUNT_SCHEMA);
}
