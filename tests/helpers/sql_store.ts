import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Database } from '@adonisjs/lucid/database'
import { Logger } from '@adonisjs/core/logger'
import { Application } from '@adonisjs/core/app'
import { Emitter } from '@adonisjs/core/events'
import {
  LucidControlStore,
  createMasqueradeModesTableV1,
  createMasqueradeEventsTableV1,
} from '../../src/stores/lucid.ts'
import { createIdleRowAfterTransition } from '../../src/mode_transition.ts'
import type {
  ActiveModeRow,
  CompareAndSetInput,
  IdleModeRow,
  TransitionEvent,
} from '../../src/types.ts'

export function transition(
  revision = 1,
  actorId: string = randomUUID()
): CompareAndSetInput & { next: ActiveModeRow } {
  const owner = { namespace: 'sql', actorId, actorIncarnation: 'original' }
  const id = randomUUID()
  const next: ActiveModeRow = {
    ...owner,
    revision,
    revisionNonce: 'a'.repeat(32),
    modeId: randomUUID(),
    lastTransitionId: id,
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: 'active',
    access: 'view',
    targetId: 'diana-prince',
    targetIncarnation: 'original',
    actorStampHash: 'a'.repeat(64),
    targetStampHash: 'b'.repeat(64),
    reason: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-01T00:15:00.000Z',
  }
  return {
    owner,
    expected: revision === 1 ? null : revision - 1,
    next,
    event: {
      ...owner,
      id,
      modeId: next.modeId,
      at: next.updatedAt,
      kind: 'started',
      outcomeCode: 'started',
      revision,
      targetId: next.targetId,
      targetIncarnation: next.targetIncarnation,
      access: next.access,
    },
  }
}

export function endingTransition(
  row: ActiveModeRow,
  kind: Exclude<TransitionEvent['kind'], 'started'> = 'stopped',
  at = row.updatedAt
): CompareAndSetInput & { next: IdleModeRow } {
  const { namespace, actorId, actorIncarnation, modeId, targetId, targetIncarnation, access } = row
  const owner = { namespace, actorId, actorIncarnation }
  const event: TransitionEvent = {
    ...owner,
    id: randomUUID(),
    at,
    kind,
    outcomeCode: kind,
    modeId,
    targetId,
    targetIncarnation,
    access,
    revision: row.revision + 1,
  }
  return { owner, expected: row.revision, next: createIdleRowAfterTransition(row, event), event }
}

export async function sqlFixture(options: { poolMax?: number; createTables?: boolean } = {}) {
  const createTables = options.createTables ?? true
  const selectedClient = process.env.DB_CLIENT
  if (
    selectedClient !== undefined &&
    selectedClient !== 'better-sqlite3' &&
    selectedClient !== 'pg'
  )
    throw new Error(`Unsupported DB_CLIENT: ${selectedClient}; use pg or better-sqlite3`)
  const directory = await mkdtemp(join(tmpdir(), 'masquerade_sql_'))
  const pg = selectedClient === 'pg'
  const schema = `store_${randomUUID().replaceAll('-', '')}`
  const databases: Database[] = []
  function database() {
    const config = pg
      ? {
          client: 'pg' as const,
          connection: {
            host: process.env.DB_HOST ?? '127.0.0.1',
            port: Number(process.env.DB_PORT ?? 55432),
            user: process.env.DB_USER ?? 'account_kit',
            password: process.env.DB_PASSWORD ?? '',
            database: process.env.DB_DATABASE ?? 'package_test',
          },
          searchPath: [schema],
          pool: { min: 1, max: options.poolMax ?? 1 },
        }
      : {
          client: 'better-sqlite3' as const,
          connection: { filename: join(directory, 'store.sqlite') },
          useNullAsDefault: true,
          pool: { min: 1, max: options.poolMax ?? 1 },
        }
    const db = new Database(
      { connection: 'test', connections: { test: config } },
      new Logger({ name: 'test', enabled: false }),
      new Emitter(new Application(new URL('../../', import.meta.url), { environment: 'test' }))
    )
    databases.push(db)
    return db
  }
  const first = database()
  const client = first.connection()
  let schemaCreated = false
  let second: ReturnType<Database['connection']>
  try {
    if (pg) {
      await first.rawQuery(`create schema ${schema}`)
      schemaCreated = true
    }
    if (createTables) {
      await client.schema.createTable('masquerade_modes', createMasqueradeModesTableV1)
      await client.schema.createTable('masquerade_events', createMasqueradeEventsTableV1)
    }
    second = database().connection()
    if (!pg) {
      await client.rawQuery('PRAGMA busy_timeout = 5')
      await second.rawQuery('PRAGMA busy_timeout = 5')
    }
  } catch (error) {
    try {
      if (schemaCreated) await first.rawQuery(`drop schema ${schema} cascade`)
    } finally {
      await Promise.allSettled(databases.map((db) => db.manager.closeAll()))
      await rm(directory, { recursive: true, force: true })
    }
    throw error
  }

  return {
    pg,
    db: first,
    client,
    second,
    store: new LucidControlStore(client),
    other: new LucidControlStore(second),
    async cleanup() {
      try {
        if (createTables) {
          await client.schema.dropTable('masquerade_events')
          await client.schema.dropTable('masquerade_modes')
        }
        if (pg) await first.rawQuery(`drop schema ${schema}${createTables ? '' : ' cascade'}`)
      } finally {
        try {
          await Promise.all(databases.map((db) => db.manager.closeAll()))
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
      }
    },
  }
}
