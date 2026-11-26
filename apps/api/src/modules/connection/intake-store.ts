import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { createDatabase } from '../../db/client.js';
import {
  intakeEvents,
  intakeGaps,
  intakeOffsets,
  intakeWireSnapshots,
  monitoringRooms,
  nativeStateRecords,
  nativeStateSnapshots,
} from '../../db/schema.js';
import { config } from '../../shared/config/index.js';
import type { OwnerReply } from './owner-client.js';
import { retainEvents } from './retained-event.js';

function cursorSequence(cursor: string, instance: string) {
  const prefix = `${instance}:owner:`;
  if (!cursor.startsWith(prefix) || !/^\d+$/.test(cursor.slice(prefix.length)))
    throw new Error('INVALID_OWNER_CURSOR');
  return BigInt(cursor.slice(prefix.length));
}
/** A dedicated PostgreSQL lease fences consumers; data and cursor commit together. */
export class IntakeStore {
  private connection?: ReturnType<typeof createDatabase>;
  private session?: PoolClient;
  private consumer?: string;
  private lost = false;
  async acquire(consumer: string) {
    if (this.session) throw new Error('INTAKE_LEASE_ALREADY_HELD');
    if (!config.DATABASE_URL) throw new Error('INTAKE_DATABASE_REQUIRED');
    this.connection = createDatabase(config.DATABASE_URL);
    const session = await this.connection.pool.connect();
    this.session = session;
    session.on('error', () => {
      this.lost = true;
    });
    try {
      const result = await session.query(
        'SELECT pg_try_advisory_lock(271813,hashtext($1)) AS acquired',
        [consumer],
      );
      if (!result.rows[0]?.acquired) throw new Error('INTAKE_CONSUMER_ALREADY_RUNNING');
      this.consumer = consumer;
      this.lost = false;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private get database() {
    if (!this.session || this.lost || !this.consumer) throw new Error('INTAKE_LEASE_UNAVAILABLE');
    return drizzle(this.session);
  }
  async cursor() {
    const [row] = await this.database
      .select()
      .from(intakeOffsets)
      .where(eq(intakeOffsets.consumer, this.consumer ?? ''));
    return row;
  }
  async archivedCursor(snapshotId: string) {
    const rows = await this.database
      .select({ value: nativeStateRecords.body })
      .from(nativeStateRecords)
      .innerJoin(nativeStateSnapshots, eq(nativeStateSnapshots.pk, nativeStateRecords.snapshotPk))
      .where(
        and(
          eq(nativeStateSnapshots.id, snapshotId),
          eq(nativeStateSnapshots.complete, true),
          eq(nativeStateRecords.tableName, 'settings'),
          sql`${nativeStateRecords.body}->>'key' = 'connection_event_cursor'`,
        ),
      );
    const encoded = rows[0]?.value.value;
    const value: unknown = typeof encoded === 'string' ? JSON.parse(encoded) : null;
    if (rows.length !== 1 || typeof value !== 'string')
      throw Error('ARCHIVED_ANALYTICS_CURSOR_REQUIRED');
    return value;
  }
  async initialize(instance: string, cursor: string) {
    cursorSequence(cursor, instance);
    await this.database
      .insert(intakeOffsets)
      .values({ consumer: this.consumer ?? '', ownerInstance: instance, cursor })
      .onConflictDoNothing();
    const current = await this.cursor();
    if (current?.ownerInstance !== instance || current.cursor !== cursor)
      throw new Error('INTAKE_CHECKPOINT_ALREADY_EXISTS');
  }
  /**
   * Follow a restarted connection server (user decision 2026-11-25): move the
   * checkpoint to its first event and record the boundary as a gap. The previous
   * server's unread tail is not claimed as collected.
   */
  async adoptOwner(
    previous: { ownerInstance: string; cursor: string },
    instance: string,
    initial: string,
  ) {
    if (cursorSequence(initial, instance) !== 0n) throw new Error('INVALID_OWNER_CURSOR');
    await this.database.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(intakeOffsets)
        .where(eq(intakeOffsets.consumer, this.consumer ?? ''))
        .for('update');
      if (
        !current ||
        current.ownerInstance !== previous.ownerInstance ||
        current.cursor !== previous.cursor
      )
        throw new Error('INTAKE_CHECKPOINT_CONFLICT');
      await tx
        .insert(intakeGaps)
        .values({
          consumer: this.consumer ?? '',
          ownerInstance: previous.ownerInstance,
          cursor: previous.cursor,
          reason: 'owner_boundary',
        })
        .onConflictDoNothing();
      await tx
        .update(intakeOffsets)
        .set({ ownerInstance: instance, cursor: initial, updatedAt: new Date() })
        .where(eq(intakeOffsets.consumer, this.consumer ?? ''));
    });
    return initial;
  }
  async accept(expected: string, reply: OwnerReply) {
    if (!reply.state.connected || reply.state.stream_error) throw new Error('OWNER_NOT_HEALTHY');
    const result = reply.result as {
      events?: unknown;
      next_cursor?: unknown;
      gap?: unknown;
      history_sync_required?: unknown;
    };
    if (!result || !Array.isArray(result.events) || typeof result.next_cursor !== 'string')
      throw new Error('INVALID_OWNER_EVENT_BATCH');
    const instance = reply.state.instance_id,
      next = result.next_cursor;
    if (cursorSequence(next, instance) < cursorSequence(expected, instance))
      throw new Error('OWNER_CURSOR_REGRESSION');
    const { records, snapshots, rooms } = retainEvents(result.events, reply.cache, instance);
    await this.database.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(intakeOffsets)
        .where(eq(intakeOffsets.consumer, this.consumer ?? ''))
        .for('update');
      if (!current || current.ownerInstance !== instance || current.cursor !== expected)
        throw new Error('INTAKE_CHECKPOINT_CONFLICT');
      if (rooms.length) {
        // Share the room-policy lock with the import and settings paths.
        await tx.execute(sql`select pg_advisory_xact_lock(271826,1)`);
        await tx
          .insert(monitoringRooms)
          .values(
            rooms.map(({ roomId, name }) => ({
              roomId,
              body: {
                id: roomId,
                name: name ?? `방 이름 확인 중 · ${roomId.slice(-6)}`,
                title_verified: Number(Boolean(name)),
              },
              metrics: {},
              excluded: false,
              joined: true,
            })),
          )
          .onConflictDoUpdate({
            target: monitoringRooms.roomId,
            set: { body: sql`${monitoringRooms.body} || excluded.body` },
            setWhere: sql`excluded.body->>'title_verified' = '1' AND
            (${monitoringRooms.body}->>'name' IS DISTINCT FROM excluded.body->>'name'
             OR ${monitoringRooms.body}->>'title_verified' IS DISTINCT FROM '1')`,
          });
        const eligible = new Set(
          (
            await tx
              .select({ roomId: monitoringRooms.roomId })
              .from(monitoringRooms)
              .where(
                and(
                  inArray(
                    monitoringRooms.roomId,
                    rooms.map(({ roomId }) => roomId),
                  ),
                  eq(monitoringRooms.joined, true),
                  eq(monitoringRooms.excluded, false),
                ),
              )
          ).map(({ roomId }) => roomId),
        );
        const admitted = records.filter(({ roomId }) => eligible.has(roomId));
        const wire = snapshots.filter(({ roomId }) => eligible.has(roomId));
        if (admitted.length) await tx.insert(intakeEvents).values(admitted).onConflictDoNothing();
        if (wire.length) await tx.insert(intakeWireSnapshots).values(wire).onConflictDoNothing();
      }
      if (result.gap === true || result.history_sync_required === true)
        await tx
          .insert(intakeGaps)
          .values({
            consumer: this.consumer ?? '',
            ownerInstance: instance,
            cursor: expected,
            reason: 'owner_event_gap',
          })
          .onConflictDoNothing();
      await tx
        .update(intakeOffsets)
        .set({ cursor: next, updatedAt: new Date() })
        .where(eq(intakeOffsets.consumer, this.consumer ?? ''));
    });
    return next;
  }
  async close() {
    this.session?.release(true);
    this.session = undefined;
    await this.connection?.pool.end();
    this.connection = undefined;
  }
}
