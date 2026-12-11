import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { describe, expect, test } from 'bun:test';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { ControlPlane, HermesRunsHttpAdapter } from '../src/core.js';
import { dispatchOfficePlatformRoutes } from '../src/office-bridge.js';
import { EcosystemDelegatorHub } from '../src/ecosystem/index.js';

/**
 * Route-level behavior of POST /v1/ecosystem/image-generate beyond the guards
 * covered in office-evolution-e2e.test.ts (400/423/503): idempotent replay must
 * return the SAME receipt without a second paid execution, and reusing a key
 * with a different payload is a 409 conflict.
 */
const owner = 'alice';

const imgRequest = (key: string | undefined, body: unknown = { prompt: '白板草图', aspect_ratio: '1:1' }) =>
  new Request('http://localhost/v1/ecosystem/image-generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body),
  });

const dispatch = (control: ControlPlane, request: Request) =>
  dispatchOfficePlatformRoutes(request, new URL(request.url), owner, control, control.office);

describe('ecosystem image-generate idempotency', () => {
  test('same Idempotency-Key replays the original receipt without re-running the CLI', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    try {
      const executions: string[][] = [];
      control.office.ecosystem = new EcosystemDelegatorHub({
        runCommand: async (argv) => {
          executions.push(argv);
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: `img_${executions.length}`, receipt_ref: 'rcpt_stable' } }) };
        },
        hasCli: () => true,
      });

      const first = await dispatch(control, imgRequest('img_replay_1'));
      expect(first).toBeDefined();
      expect(first!.status).toBe(201);
      const receipt1 = (await first!.json()) as { receipt_ref: string; artifact_ref: string; replayed: boolean };
      expect(receipt1.replayed).toBe(false);
      expect(receipt1.artifact_ref).toBe('eikona:img_1');

      const second = await dispatch(control, imgRequest('img_replay_1'));
      expect(second).toBeDefined();
      expect(second!.status).toBe(200);
      const receipt2 = (await second!.json()) as typeof receipt1;
      // Same result object, flagged as a replay — the paid CLI ran exactly once.
      expect(receipt2.receipt_ref).toBe(receipt1.receipt_ref);
      expect(receipt2.artifact_ref).toBe(receipt1.artifact_ref);
      expect(receipt2.replayed).toBe(true);
      expect(executions).toHaveLength(1);
    } finally {
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });

  test('concurrent same-key requests wait for one paid execution and share its receipt', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    try {
      let executions = 0;
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      control.office.ecosystem = new EcosystemDelegatorHub({
        runCommand: async () => {
          executions += 1;
          await blocked;
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'img_shared', receipt_ref: 'rcpt_shared' } }) };
        },
        hasCli: () => true,
      });
      const first = dispatch(control, imgRequest('img_concurrent_1'));
      const second = dispatch(control, imgRequest('img_concurrent_1'));
      // Route parsing and store initialization are async before the injected runner
      // is reached; wait until the first claim has entered the blocking runner.
      for (let i = 0; i < 100 && executions === 0; i += 1) await Bun.sleep(1);
      expect(executions).toBe(1);
      release();
      const [a, b] = await Promise.all([first, second]);
      expect(a!.status).toBe(201);
      expect(b!.status).toBe(200);
      const receipt1 = await a!.json();
      const receipt2 = await b!.json();
      expect(receipt1.receipt_ref).toBe(receipt2.receipt_ref);
      expect(receipt1.artifact_ref).toBe(receipt2.artifact_ref);
      expect(executions).toBe(1);
    } finally {
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });

  test('different payload is rejected while the first paid execution is still pending', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    let release!: () => void;
    try {
      let executions = 0;
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      control.office.ecosystem = new EcosystemDelegatorHub({
        runCommand: async () => {
          executions += 1;
          await blocked;
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'img_pending', receipt_ref: 'rcpt_pending' } }) };
        },
        hasCli: () => true,
      });
      const first = dispatch(control, imgRequest('img_pending_conflict', { prompt: 'first', aspect_ratio: '1:1' }));
      for (let i = 0; i < 100 && executions === 0; i += 1) await Bun.sleep(1);
      expect(executions).toBe(1);

      const conflict = await dispatch(control, imgRequest('img_pending_conflict', { prompt: 'different', aspect_ratio: '1:1' })).then(
        (res) => res,
        (err: { status?: number; code?: string }) => err,
      );
      expect(conflict).toMatchObject({ status: 409, code: 'idempotency_conflict' });
      expect(executions).toBe(1);
      release();
      expect((await first)!.status).toBe(201);
    } finally {
      release!();
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });

  test('a reentrant same-key image request observes the claim before downstream starts another execution', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    let release!: () => void;
    try {
      let executions = 0;
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      // 确定性屏障：不靠轮询等下游启动，由 runCommand 首次进入时显式放行，
      // 避免 CI 负载下 100ms 轮询预算耗尽造成假失败。
      let entered!: () => void;
      const enteredDownstream = new Promise<void>((resolve) => { entered = resolve; });
      let reentrant: Promise<Response | undefined> | undefined;
      control.office.ecosystem = new EcosystemDelegatorHub({
        runCommand: async () => {
          executions += 1;
          if (executions === 1) {
            reentrant = dispatch(control, imgRequest('img_reentrant', { prompt: 'same', aspect_ratio: '1:1' }));
            entered();
          }
          await blocked;
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'img_reentrant', receipt_ref: 'rcpt_reentrant' } }) };
        },
        hasCli: () => true,
      });
      const first = dispatch(control, imgRequest('img_reentrant', { prompt: 'same', aspect_ratio: '1:1' }));
      await enteredDownstream;
      expect(executions).toBe(1);
      expect(reentrant).toBeDefined();
      release();
      const [firstResponse, reentrantResponse] = await Promise.all([first, reentrant!]);
      expect(firstResponse!.status).toBe(201);
      expect(reentrantResponse!.status).toBe(200);
      // 重入方必须是同一笔执行的 replay，而不是"另一个 200 但不同回执"。
      const firstBody = (await firstResponse!.json()) as { receipt_ref?: string };
      const reentrantBody = (await reentrantResponse!.json()) as { receipt_ref?: string };
      expect(reentrantBody.receipt_ref).toBe(firstBody.receipt_ref);
      expect(executions).toBe(1);
    } finally {
      release!();
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });

  test('same Idempotency-Key with a different payload is rejected as a conflict', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    try {
      const executions: string[][] = [];
      control.office.ecosystem = new EcosystemDelegatorHub({
        runCommand: async (argv) => {
          executions.push(argv);
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'img_a', receipt_ref: 'rcpt_a' } }) };
        },
        hasCli: () => true,
      });

      const created = await dispatch(control, imgRequest('img_conflict_1'));
      expect(created!.status).toBe(201);
      expect(executions).toHaveLength(1);

      // A different prompt under the same key is not a replay — it must be refused.
      // (The HTTP layer maps ControlPlaneApiError to a 409 response; at dispatch
      // level we assert the error itself.)
      const conflict = await dispatch(control, imgRequest('img_conflict_1', { prompt: '完全不同的提示词', aspect_ratio: '1:1' })).then(
        (res) => res,
        (err: { status?: number; code?: string }) => err,
      );
      expect(conflict).toMatchObject({ status: 409, code: 'idempotency_conflict' });
      // Still exactly one execution: the conflicting request never reached the CLI.
      expect(executions).toHaveLength(1);
    } finally {
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });
});
