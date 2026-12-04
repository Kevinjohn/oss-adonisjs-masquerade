/** A named CHECK constraint of a fixed v1 Lucid table. */
export interface TableCheck {
  name: string
  expression: string
}

/** The CHECK constraints of the v1 modes table, in creation order. */
export const modesTableChecks: TableCheck[] = [
  { name: 'masquerade_modes_state_check', expression: "state IN ('idle', 'active')" },
  {
    name: 'masquerade_modes_access_check',
    expression: "access IS NULL OR access IN ('view', 'edit')",
  },
  { name: 'masquerade_modes_expiry_check', expression: 'expires_at > started_at' },
  {
    name: 'masquerade_modes_lifecycle_check',
    expression: `(state = 'idle' AND mode_id IS NULL AND access IS NULL AND target_id IS NULL
      AND target_incarnation IS NULL AND actor_stamp_hash IS NULL AND target_stamp_hash IS NULL
      AND reason IS NULL AND started_at IS NULL AND expires_at IS NULL
      AND ended_mode_fingerprint IS NOT NULL AND length(ended_mode_fingerprint) = 64)
    OR (state = 'active' AND mode_id IS NOT NULL AND access IS NOT NULL AND target_id IS NOT NULL
      AND target_incarnation IS NOT NULL AND actor_stamp_hash IS NOT NULL AND target_stamp_hash IS NOT NULL
      AND started_at IS NOT NULL AND expires_at IS NOT NULL AND ended_mode_fingerprint IS NULL)`,
  },
]

/** The CHECK constraints of the v1 events table, in creation order. */
export const eventsTableChecks: TableCheck[] = [
  {
    name: 'masquerade_events_kind_check',
    expression:
      "kind IN ('started', 'stopped', 'expired', 'invalidated', 'start_denied', 'stop_denied', 'control_noop')",
  },
  {
    name: 'masquerade_events_access_check',
    expression: "access IS NULL OR access IN ('view', 'edit')",
  },
  {
    name: 'masquerade_events_lifecycle_check',
    expression: `(kind NOT IN ('started', 'stopped', 'expired', 'invalidated')
      OR (mode_id IS NOT NULL AND target_id IS NOT NULL AND target_incarnation IS NOT NULL AND access IS NOT NULL))
    AND (reason IS NULL OR kind = 'started')
    AND (kind <> 'control_noop' OR mode_id IS NULL)`,
  },
]
