import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/db/client.js';
import { collectorCommands } from '../../src/db/schema.js';
import { OwnerClient } from '../../src/modules/connection/owner-client.js';
import { OwnerIngest } from '../../src/modules/connection/owner-ingest.service.js';
import { ForumControl } from '../../src/modules/forum-intake/forum-control.js';
import { ForumController } from '../../src/modules/forum-intake/forum-controller.js';
import { ForumStore } from '../../src/modules/forum-intake/forum-store.js';
import { config } from '../../src/shared/config/index.js';
import { ResponseInterceptor } from '../../src/shared/interceptors/response.interceptor.js';

const extension = 'a'.repeat(32),
  token = 'syntheticcollector'.repeat(3);
const headers = {
  authorization: `Bearer ${token}`,
  'x-mention-extension': extension,
  origin: `chrome-extension://${extension}`,
};
const base = '/collector/pokergosu/v1';
const capture = () => ({
  eventId: randomUUID(),
  operation: 'thread',
  page_url: 'https://www.pokergosu.com/free/9999999999999999999',
  capturedAt: '2026-11-13T07:00:00.000Z',
  data: {
    id: '9999999999999999999',
    url: 'https://www.pokergosu.com/free/9999999999999999999',
    title: '합성 APL 없는 원문',
    body: '포함 키워드가 없어도 저장할 합성 본문',
    author: '',
    published_at: null,
    comments: [],
    images: [],
    comment_coverage: 'visible-complete',
    expected_comments: 0,
    unavailable_comments: 0,
    skipped_comments: [],
  },
});
describe('independent flat forum intake on PostgreSQL', () => {
  let container: StartedPostgreSqlContainer, store: ForumStore, app: NestFastifyApplication;
  const prior = config.DATABASE_URL;
  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    config.DATABASE_URL = container.getConnectionUri();
    const c = createDatabase(config.DATABASE_URL, true);
    try {
      await migrate(c.db, { migrationsFolder: path.resolve('drizzle') });
    } finally {
      await c.pool.end();
    }
    store = new ForumStore();
    await store.register('synthetic', extension, token);
    const module = await Test.createTestingModule({
      controllers: [ForumController],
      providers: [{ provide: ForumStore, useValue: store }],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await store?.close();
    config.DATABASE_URL = prior;
    await container?.stop();
  });
  it('authenticates collector identity and returns flat status without web settings', async () => {
    const denied = await app.inject({ method: 'GET', url: `${base}/status` });
    expect(denied.statusCode).toBe(403);
    const response = await app.inject({ method: 'GET', url: `${base}/status`, headers });
    expect(response.json()).toMatchObject({
      protocolVersion: 1,
      threads: 0,
      matched: 0,
      collectorId: 'synthetic',
    });
    expect(response.json().success).toBeUndefined();
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `${base}/status`,
          headers: { ...headers, 'x-mention-extension': 'b'.repeat(32) },
        })
      ).statusCode,
    ).toBe(403);
  });
  it('durably accepts exact decimal identity and raw content while matching is pending', async () => {
    const input = capture();
    const response = await app.inject({
      method: 'POST',
      url: `${base}/capture`,
      headers,
      payload: input,
    });
    expect(response.statusCode).toBe(201);
    const ack = response.json();
    expect(ack).toMatchObject({ saved: true, accepted: true, matchStatus: 'pending', comments: 0 });
    expect(ack.eligible).toBeUndefined();
    expect(ack.success).toBeUndefined();
    const duplicate = await app.inject({
      method: 'POST',
      url: `${base}/capture`,
      headers,
      payload: input,
    });
    expect(duplicate.json()).toEqual(ack);
    const conflict = await app.inject({
      method: 'POST',
      url: `${base}/capture`,
      headers,
      payload: { ...input, data: { ...input.data, body: '다른 내용' } },
    });
    expect(conflict.statusCode).toBe(409);
    const c = createDatabase(config.DATABASE_URL ?? '');
    try {
      const result = await c.pool.query('SELECT native_id FROM forum_threads');
      expect(result.rows[0].native_id).toBe('9999999999999999999');
      expect(
        (await c.pool.query('SELECT payload FROM collector_inbox')).rows[0].payload.data.body,
      ).toBe(input.data.body);
    } finally {
      await c.pool.end();
    }
  });
  it('bounds discovery and preserves pinned evidence and excludes unobserved search IDs', async () => {
    const url = 'https://www.pokergosu.com/free/search?s=1&v=APL';
    const list = {
      eventId: randomUUID(),
      operation: 'list',
      page_url: url,
      data: [{ id: '99', url: 'https://www.pokergosu.com/free/99', pinned: true }],
    };
    expect(
      (await app.inject({ method: 'POST', url: `${base}/capture`, headers, payload: list }))
        .statusCode,
    ).toBe(201);
    const plan = await app.inject({
      method: 'POST',
      url: `${base}/search/plan`,
      headers,
      payload: { url, ids: ['99', '100'] },
    });
    expect(plan.json().queue).toEqual([{ id: '99', url: 'https://www.pokergosu.com/free/99' }]);
    const c = createDatabase(config.DATABASE_URL ?? '');
    try {
      expect(
        (await c.pool.query("SELECT pinned FROM forum_threads WHERE native_id='99'")).rows[0]
          .pinned,
      ).toBe(true);
    } finally {
      await c.pool.end();
    }
  });
  it('queues up to 24 search results and counts all pending posts', async () => {
    const url = 'https://www.pokergosu.com/free/search?s=1&v=APL';
    const ids = Array.from({ length: 25 }, (_, index) => String(1000 + index));
    const data = ids.map((id) => ({ id, url: `https://www.pokergosu.com/free/${id}` }));
    const saved = await app.inject({
      method: 'POST',
      url: `${base}/capture`,
      headers,
      payload: { eventId: randomUUID(), operation: 'list', page_url: url, data },
    });
    expect(saved.statusCode).toBe(201);
    const plan = await app.inject({
      method: 'POST',
      url: `${base}/search/plan`,
      headers,
      payload: { url, ids },
    });
    expect(plan.json().queue).toHaveLength(24);
    expect(plan.json().pending_threads).toBe(25);
  });
  it('plans later search result pages with the first page and rejects pages past three', async () => {
    const url =
      'https://www.pokergosu.com/free/search?s=1&v=%25EA%25B0%259C%25EC%25B8%25A0%25EB%25B9%2584';
    const post = (id: string) => ({ id, url: `https://www.pokergosu.com/free/${id}` });
    for (const [page_url, id] of [
      [url, '201'],
      [`${url}&page=2`, '202'],
      [`${url}&page=3`, '203'],
    ] as const)
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `${base}/capture`,
            headers,
            payload: { eventId: randomUUID(), operation: 'list', page_url, data: [post(id)] },
          })
        ).statusCode,
      ).toBe(201);
    const plan = await app.inject({
      method: 'POST',
      url: `${base}/search/plan`,
      headers,
      payload: { url, ids: ['201', '202', '203'] },
    });
    expect(
      plan
        .json()
        .queue.map((p: { id: string }) => p.id)
        .sort(),
    ).toEqual(['201', '202', '203']);
    // The same post seen on page 1 and again on page 2 is planned once.
    await app.inject({
      method: 'POST',
      url: `${base}/capture`,
      headers,
      payload: {
        eventId: randomUUID(),
        operation: 'list',
        page_url: `${url}&page=2`,
        data: [post('201')],
      },
    });
    const again = await app.inject({
      method: 'POST',
      url: `${base}/search/plan`,
      headers,
      payload: { url, ids: ['201', '202', '203'] },
    });
    expect(
      again
        .json()
        .queue.map((p: { id: string }) => p.id)
        .sort(),
    ).toEqual(['201', '202', '203']);
    expect(again.json().pending_threads).toBe(3);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/capture`,
          headers,
          payload: {
            eventId: randomUUID(),
            operation: 'list',
            page_url: `${url}&page=4`,
            data: [post('204')],
          },
        })
      ).statusCode,
    ).toBe(400);
  });
  it('rejects invalid coverage and malformed source URLs instead of claiming acceptance', async () => {
    const input = capture();
    const invalid = { ...input, data: { ...input.data, expected_comments: 4 } };
    expect(
      (await app.inject({ method: 'POST', url: `${base}/capture`, headers, payload: invalid }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/capture`,
          headers,
          payload: { ...input, page_url: 'https://evil.invalid/free/1' },
        })
      ).statusCode,
    ).toBe(400);
  });
  it('leases commands once, scopes owners and retains late receipts without replay', async () => {
    const principal = await store.authenticate(headers);
    const control = new ForumControl(store);
    const command = await control.enqueue(principal, { action: 'stop' });
    expect(command).toBeDefined();
    if (!command) throw Error('COMMAND_NOT_CREATED');
    const client = { instance: randomUUID(), version: '0.7.0', permission: true, enabled: true };
    const first = await control.poll(principal, client);
    expect(first).toMatchObject({ state: 'LEASED', command: { id: command.id, action: 'stop' } });
    expect(await control.poll(principal, client)).toMatchObject({
      state: 'COMMAND_IN_FLIGHT',
      command: null,
    });
    expect(await control.poll(principal, { ...client, instance: randomUUID() })).toMatchObject({
      state: 'ANOTHER_CLIENT_CONNECTED',
      command: null,
    });
    await store.db
      .update(collectorCommands)
      .set({ expiresAt: new Date(0) })
      .where(eq(collectorCommands.id, command.id));
    expect(await control.poll(principal, client)).toMatchObject({ state: 'IDLE', command: null });
    const receipt = {
      instance: client.instance,
      id: command.id,
      result: { ok: true, code: 'STOPPED' },
    };
    expect(await control.ack(principal, receipt)).toEqual({ acknowledged: true });
    expect(await control.ack(principal, receipt)).toEqual({ acknowledged: true });
    await expect(
      control.ack(principal, { ...receipt, result: { ok: false, code: 'ERROR' } }),
    ).rejects.toThrow('CONFLICT');
    await expect(control.ack(principal, { ...receipt, instance: randomUUID() })).rejects.toThrow(
      'OWNER',
    );
  });
  it('accepts forum content during a Kakao outage and resumes polling after recovery', async () => {
    const enabled = config.KAKAO_EVENTS_ENABLED;
    const cursor = config.KAKAO_START_CURSOR;
    const instance = 'offline-test';
    const reply = {
      ok: true as const,
      state: {
        connected: true,
        instance_id: instance,
        initial_cursor: instance + ':owner:0',
        event_cursor: instance + ':owner:0',
        event_capacity: 100,
        stream_error: null,
      },
      result: {
        events: [],
        gap: false,
        history_sync_required: false,
        next_cursor: instance + ':owner:0',
      },
      cache: {},
    };
    const status = vi
      .spyOn(OwnerClient.prototype, 'status')
      .mockResolvedValueOnce({ ...reply, state: { ...reply.state, connected: false } })
      .mockResolvedValue(reply);
    const events = vi
      .spyOn(OwnerClient.prototype, 'events')
      .mockResolvedValueOnce(reply)
      .mockImplementation(
        (_cursor, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(Error('aborted')), { once: true });
          }),
      );
    const module = await Test.createTestingModule({
      controllers: [ForumController],
      providers: [OwnerIngest, { provide: ForumStore, useValue: store }],
    }).compile();
    const service = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    try {
      config.KAKAO_EVENTS_ENABLED = true;
      config.KAKAO_START_CURSOR = reply.state.initial_cursor;
      await service.init();
      await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(1));
      const saved = await service.inject({
        method: 'POST',
        url: `${base}/capture`,
        headers,
        payload: capture(),
      });
      expect(saved.json().saved).toBe(true);
      await vi.waitFor(() => expect(events.mock.calls.length).toBeGreaterThanOrEqual(2), {
        timeout: 40000,
      });
    } finally {
      await service.close();
      status.mockRestore();
      events.mockRestore();
      config.KAKAO_EVENTS_ENABLED = enabled;
      config.KAKAO_START_CURSOR = cursor;
    }
  }, 50000);
});
