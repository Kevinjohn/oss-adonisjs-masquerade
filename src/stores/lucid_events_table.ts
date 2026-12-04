import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Define the fixed v1 events table columns and indexes. UTC instants use canonical ISO text.
 *
 * @example
 * ```ts
 * import {
 *   MASQUERADE_EVENTS_TABLE,
 *   createMasqueradeEventsTableV1,
 * } from '@kevinjohn/adonisjs-masquerade/stores/lucid'
 * import { BaseSchema } from '@adonisjs/lucid/schema'
 *
 * export default class extends BaseSchema {
 *   // LucidControlStore reads exactly this table name.
 *   protected tableName = MASQUERADE_EVENTS_TABLE
 *
 *   async up() {
 *     this.schema.createTable(this.tableName, createMasqueradeEventsTableV1)
 *   }
 * }
 * ```
 */
export function createMasqueradeEventsTableV1(
  table: Parameters<Parameters<QueryClientContract['schema']['createTable']>[1]>[0]
): void {
  table.string('id', 36).primary()
  table.string('mode_id', 36).nullable()
  table.string('authority_namespace', 128).notNullable()
  table.string('actor_id', 255).notNullable()
  table.string('actor_incarnation', 128).notNullable()
  table.string('target_id', 255).nullable()
  table.string('target_incarnation', 128).nullable()
  table.string('at', 24).notNullable()
  table.string('kind', 32).notNullable()
  table.string('outcome_code', 128).notNullable()
  table.string('access', 8).nullable()
  table.bigInteger('revision').notNullable()
  table.text('reason').nullable()
  table.check(
    "kind IN ('started', 'stopped', 'expired', 'invalidated', 'start_denied', 'stop_denied', 'control_noop')",
    [],
    'masquerade_events_kind_check'
  )
  table.check("access IS NULL OR access IN ('view', 'edit')", [], 'masquerade_events_access_check')
  table.check(
    `(kind NOT IN ('started', 'stopped', 'expired', 'invalidated')
      OR (mode_id IS NOT NULL AND target_id IS NOT NULL AND target_incarnation IS NOT NULL AND access IS NOT NULL))
    AND (reason IS NULL OR kind = 'started')
    AND (kind <> 'control_noop' OR mode_id IS NULL)`,
    [],
    'masquerade_events_lifecycle_check'
  )
  table.index(['at', 'id'], 'masquerade_events_retention_index')
}
