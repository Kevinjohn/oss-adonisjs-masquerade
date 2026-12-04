import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Define the fixed v1 modes table columns and indexes. UTC instants use canonical ISO text.
 *
 * @example
 * ```ts
 * import {
 *   MASQUERADE_MODES_TABLE,
 *   createMasqueradeModesTableV1,
 * } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
 * import { BaseSchema } from '@adonisjs/lucid/schema'
 *
 * export default class extends BaseSchema {
 *   // LucidControlStore reads exactly this table name.
 *   protected tableName = MASQUERADE_MODES_TABLE
 *
 *   async up() {
 *     this.schema.createTable(this.tableName, createMasqueradeModesTableV1)
 *   }
 * }
 * ```
 */
export function createMasqueradeModesTableV1(
  table: Parameters<Parameters<QueryClientContract['schema']['createTable']>[1]>[0]
): void {
  table.string('authority_namespace', 128).notNullable()
  table.string('actor_id', 255).notNullable()
  table.string('actor_incarnation', 128).notNullable()
  // A primary key, not only a unique index, gives PostgreSQL logical replication a replica
  // identity, so UPDATEs succeed in databases with a FOR ALL TABLES publication.
  table.primary(
    ['authority_namespace', 'actor_id', 'actor_incarnation'],
    'masquerade_modes_owner_unique'
  )
  table.bigInteger('revision').notNullable()
  table.string('revision_nonce', 32).notNullable()
  table.string('state', 6).notNullable()
  table.string('access', 8).nullable()
  table.string('mode_id', 36).nullable()
  table.string('ended_mode_fingerprint', 64).nullable()
  table.string('last_transition_id', 36).notNullable()
  table.string('target_id', 255).nullable()
  table.string('target_incarnation', 128).nullable()
  table.string('actor_stamp_hash', 64).nullable()
  table.string('target_stamp_hash', 64).nullable()
  table.text('reason').nullable()
  table.string('started_at', 24).nullable()
  table.string('expires_at', 24).nullable()
  table.string('updated_at', 24).notNullable()
  table.check("state IN ('idle', 'active')", [], 'masquerade_modes_state_check')
  table.check("access IS NULL OR access IN ('view', 'edit')", [], 'masquerade_modes_access_check')
  table.check('expires_at > started_at', [], 'masquerade_modes_expiry_check')
  table.check(
    `(state = 'idle' AND mode_id IS NULL AND access IS NULL AND target_id IS NULL
      AND target_incarnation IS NULL AND actor_stamp_hash IS NULL AND target_stamp_hash IS NULL
      AND reason IS NULL AND started_at IS NULL AND expires_at IS NULL
      AND ended_mode_fingerprint IS NOT NULL AND length(ended_mode_fingerprint) = 64)
    OR (state = 'active' AND mode_id IS NOT NULL AND access IS NOT NULL AND target_id IS NOT NULL
      AND target_incarnation IS NOT NULL AND actor_stamp_hash IS NOT NULL AND target_stamp_hash IS NOT NULL
      AND started_at IS NOT NULL AND expires_at IS NOT NULL AND ended_mode_fingerprint IS NULL)`,
    [],
    'masquerade_modes_lifecycle_check'
  )
  table.index(['state', 'expires_at', 'updated_at'], 'masquerade_modes_expiry_index')
}
