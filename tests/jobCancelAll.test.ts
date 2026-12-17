import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let db: typeof import('../src/server/db.ts').db;
let cancelComfyUiJob: typeof import('../src/server/services/liveMonitor/jobCancelService.ts').cancelComfyUiJob;
let cancelAllComfyUiJobs: typeof import('../src/server/services/liveMonitor/jobCancelService.ts').cancelAllComfyUiJobs;
let getActiveGhostAndQueueItems: typeof import('../src/server/services/liveMonitor/ghostCardAggregator.ts').getActiveGhostAndQueueItems;
let liveMonitorState: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').liveMonitorState;
let isBatchCancelled: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').isBatchCancelled;
let isPromptCancelled: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').isPromptCancelled;

let wfId = 0;
let imgId = 0;
const originalFetch = globalThis.fetch;

function resetLiveMonitorState() {
  liveMonitorState.online = true;
  liveMonitorState.runningCount = 0;
  liveMonitorState.queuedCount = 0;
  liveMonitorState.runTotalJobs = 0;
  liveMonitorState.prevTotalRemaining = 0;
  liveMonitorState.progressPercent = null;
  liveMonitorState.step = null;
  liveMonitorState.maxSteps = null;
  liveMonitorState.currentNode = null;
  liveMonitorState.activePromptId = null;
  liveMonitorState.runningPromptIds.clear();
  liveMonitorState.pendingPromptIds.clear();
  liveMonitorState.finishedPromptIds.clear();
  liveMonitorState.promptProgressMap.clear();
  liveMonitorState.queuePromptMetaMap.clear();
  liveMonitorState.queuePromptSeriesMap.clear();
  liveMonitorState.recentlySubmittedPromptIds.clear();
  liveMonitorState.cancelledPromptIds.clear();
  liveMonitorState.cancelledBatchIds.clear();
}

function clearJobTables() {
  db.prepare('DELETE FROM generation_items').run();
  db.prepare('DELETE FROM generation_batches').run();
  db.prepare('DELETE FROM reproduction_jobs').run();
}

before(async () => {
  ctx = await initTempDb('couchy-job-cancel-all-test');
  ({ db } = await import('../src/server/db.ts'));
  ({ cancelComfyUiJob, cancelAllComfyUiJobs } = await import(
    '../src/server/services/liveMonitor/jobCancelService.ts'
  ));
  ({ getActiveGhostAndQueueItems } = await import(
    '../src/server/services/liveMonitor/ghostCardAggregator.ts'
  ));
  ({ liveMonitorState, isBatchCancelled, isPromptCancelled } = await import(
    '../src/server/services/liveMonitor/liveMonitorState.ts'
  ));

  wfId = Number(
    db
      .prepare(`INSERT INTO workflows (name, api_workflow_json, workflow_hash) VALUES ('WF', '{}', 'wf-cancel-all')`)
      .run().lastInsertRowid
  );
  imgId = Number(
    db
      .prepare(
        `INSERT INTO images (filename, relative_path, file_size, file_mtime, content_hash, width, height, is_missing)
         VALUES ('src.png', 'src.png', 1000, '2026-11-29T00:00:00Z', 'hash_cancel_all', 1024, 1024, 0)`
      )
      .run().lastInsertRowid
  );
});

after(() => {
  globalThis.fetch = originalFetch;
  resetLiveMonitorState();
  ctx?.cleanup();
});

describe('cancelAllComfyUiJobs', () => {
  it('cancels active generation batches, reproduction jobs, and external ComfyUI prompts atomically', async () => {
    resetLiveMonitorState();
    clearJobTables();

    const batchId = Number(
      db
        .prepare(`INSERT INTO generation_batches (workflow_id, total_count, width, height) VALUES (?, 3, 1024, 1536)`)
        .run(wfId).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO generation_items (batch_id, item_index, prompt, seed, comfyui_prompt_id, status)
       VALUES (?, 1, 'completed shot', '1', 'pid-done', 'completed'),
              (?, 2, 'running shot', '2', 'pid-running', 'submitted'),
              (?, 3, 'pending shot', '3', NULL, 'pending')`
    ).run(batchId, batchId, batchId);

    db.prepare(
      `INSERT INTO reproduction_jobs (source_image_id, workflow_id, comfyui_prompt_id, status)
       VALUES (?, ?, 'pid-repro-q', 'queued')`
    ).run(imgId, wfId);

    liveMonitorState.runningCount = 1;
    liveMonitorState.queuedCount = 2;
    liveMonitorState.activePromptId = 'pid-running';
    liveMonitorState.progressPercent = 45;
    liveMonitorState.runningPromptIds.add('pid-running');
    liveMonitorState.pendingPromptIds.add('pid-repro-q');

    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/queue') && method === 'GET') {
        return new Response(
          JSON.stringify({
            queue_running: [[0, 'pid-running']],
            queue_pending: [
              [1, 'pid-repro-q'],
              [2, 'pid-external-queued'],
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const result = await cancelAllComfyUiJobs();

    assert.equal(result.ok, true);
    assert.equal(result.cancelledItems, 3); // 2 generation_items + 1 reproduction_job
    assert.equal(result.interrupted, true);
    assert.ok(result.cancelledPrompts.includes('pid-running'));
    assert.ok(result.cancelledPrompts.includes('pid-repro-q'));
    assert.ok(result.cancelledPrompts.includes('pid-external-queued'));

    // Completed item must stay completed; pending & submitted must be cancelled
    const genStatuses = db
      .prepare('SELECT item_index, status FROM generation_items ORDER BY item_index ASC')
      .all() as Array<{ item_index: number; status: string }>;
    assert.deepEqual(genStatuses, [
      { item_index: 1, status: 'completed' },
      { item_index: 2, status: 'cancelled' },
      { item_index: 3, status: 'cancelled' },
    ]);

    const reproRow = db.prepare('SELECT status FROM reproduction_jobs LIMIT 1').get() as {
      status: string;
    };
    assert.equal(reproRow.status, 'cancelled');

    assert.equal(isBatchCancelled(batchId), true);
    assert.equal(isPromptCancelled('pid-running'), true);
    assert.equal(isPromptCancelled('pid-external-queued'), true);
    assert.equal(liveMonitorState.runningCount, 0);
    assert.equal(liveMonitorState.queuedCount, 0);
    assert.equal(liveMonitorState.progressPercent, null);

    // Verify ComfyUI received POST /queue { clear: true } and POST /interrupt
    const clearCall = calls.find((c) => c.url.endsWith('/queue') && c.method === 'POST');
    const interruptCall = calls.find((c) => c.url.endsWith('/interrupt') && c.method === 'POST');
    assert.ok(clearCall);
    assert.equal(clearCall.body, JSON.stringify({ clear: true }));
    assert.ok(interruptCall);
  });

  it('returns cleanly without interrupting ComfyUI when nothing is active', async () => {
    resetLiveMonitorState();
    clearJobTables();

    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      calls.push({ url, method });
      return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await cancelAllComfyUiJobs();

    assert.equal(result.ok, true);
    assert.equal(result.cancelledItems, 0);
    assert.deepEqual(result.cancelledPrompts, []);
    assert.equal(result.interrupted, false);
    assert.equal(
      calls.some((c) => c.url.endsWith('/interrupt')),
      false
    );
  });

  it('expands multi-image batch into individual queueItems while keeping 1 collapsed ghostItem and allows per-shot cancel', async () => {
    resetLiveMonitorState();
    clearJobTables();

    const batchId = Number(
      db
        .prepare(`INSERT INTO generation_batches (workflow_id, total_count, width, height) VALUES (?, 3, 1024, 1536)`)
        .run(wfId).lastInsertRowid
    );
    const shot1Id = Number(
      db
        .prepare(
          `INSERT INTO generation_items (batch_id, item_index, prompt, seed, comfyui_prompt_id, status)
           VALUES (?, 1, 'shot 1 prompt', '101', 'pid-shot-1', 'submitted')`
        )
        .run(batchId).lastInsertRowid
    );
    const shot2Id = Number(
      db
        .prepare(
          `INSERT INTO generation_items (batch_id, item_index, prompt, seed, comfyui_prompt_id, status)
           VALUES (?, 2, 'shot 2 prompt', '102', 'pid-shot-2', 'submitted')`
        )
        .run(batchId).lastInsertRowid
    );
    const shot3Id = Number(
      db
        .prepare(
          `INSERT INTO generation_items (batch_id, item_index, prompt, seed, comfyui_prompt_id, status)
           VALUES (?, 3, 'shot 3 prompt', '103', 'pid-shot-3', 'submitted')`
        )
        .run(batchId).lastInsertRowid
    );

    liveMonitorState.runningCount = 1;
    liveMonitorState.queuedCount = 2;
    liveMonitorState.activePromptId = 'pid-shot-1';
    liveMonitorState.progressPercent = 35;
    liveMonitorState.runningPromptIds.add('pid-shot-1');
    liveMonitorState.pendingPromptIds.add('pid-shot-2');
    liveMonitorState.pendingPromptIds.add('pid-shot-3');
    liveMonitorState.promptProgressMap.set('pid-shot-1', 35);

    const beforeCancel = getActiveGhostAndQueueItems();
    assert.equal(beforeCancel.ghostItems.length, 1);
    assert.equal(beforeCancel.queueItems.length, 3);
    assert.deepEqual(
      beforeCancel.queueItems.map((q) => q.itemId).sort((a, b) => a - b),
      [shot1Id, shot2Id, shot3Id]
    );

    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/queue') && method === 'GET') {
        return new Response(
          JSON.stringify({
            queue_running: [[0, 'pid-shot-1']],
            queue_pending: [
              [1, 'pid-shot-2'],
              [2, 'pid-shot-3'],
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    // Cancel only Shot 2 (queued) — Shot 1 and Shot 3 must remain active and ComfyUI must NOT be interrupted
    const res = await cancelComfyUiJob({
      itemId: shot2Id,
      batchId,
      comfyuiPromptId: 'pid-shot-2',
      scope: 'item',
    });

    assert.equal(res.ok, true);
    assert.equal(res.kind, 'item');
    assert.equal(res.cancelledItems, 1);
    assert.deepEqual(res.cancelledPrompts, ['pid-shot-2']);
    assert.equal(res.interrupted, false);
    assert.equal(isBatchCancelled(batchId), false);
    assert.equal(isPromptCancelled('pid-shot-2'), true);
    assert.equal(isPromptCancelled('pid-shot-1'), false);
    assert.equal(isPromptCancelled('pid-shot-3'), false);

    const statuses = db
      .prepare('SELECT id, status FROM generation_items ORDER BY item_index ASC')
      .all() as Array<{ id: number; status: string }>;
    assert.deepEqual(statuses, [
      { id: shot1Id, status: 'submitted' },
      { id: shot2Id, status: 'cancelled' },
      { id: shot3Id, status: 'submitted' },
    ]);

    const deleteCall = calls.find((c) => c.url.endsWith('/queue') && c.method === 'POST');
    assert.equal(deleteCall?.body, JSON.stringify({ delete: ['pid-shot-2'] }));
    assert.equal(
      calls.some((c) => c.url.endsWith('/interrupt')),
      false
    );

    const afterCancel = getActiveGhostAndQueueItems();
    assert.equal(afterCancel.ghostItems.length, 1);
    assert.equal(afterCancel.queueItems.length, 2);
    assert.deepEqual(
      afterCancel.queueItems.map((q) => q.itemId).sort((a, b) => a - b),
      [shot1Id, shot3Id]
    );
  });
});
