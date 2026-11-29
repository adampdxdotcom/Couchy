import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let db: typeof import('../src/server/db.ts').db;
let getActiveGhostItems: typeof import('../src/server/services/liveMonitor/ghostCardAggregator.ts').getActiveGhostItems;
let liveMonitorState: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').liveMonitorState;
let markPromptSubmitted: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').markPromptSubmitted;
let resolvePromptProgressState: typeof import('../src/server/services/liveMonitor/liveMonitorState.ts').resolvePromptProgressState;

function resetLiveMonitorState() {
  liveMonitorState.online = true;
  liveMonitorState.runningCount = 0;
  liveMonitorState.queuedCount = 0;
  liveMonitorState.progressPercent = null;
  liveMonitorState.activePromptId = null;
  liveMonitorState.lastQueueFetchMs = Date.now();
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

let wfId = 0;
let imgId = 0;

before(async () => {
  ctx = await initTempDb('couchy-ghost-queue-progress-test');
  ({ db } = await import('../src/server/db.ts'));
  ({ getActiveGhostItems } = await import(
    '../src/server/services/liveMonitor/ghostCardAggregator.ts'
  ));
  ({ liveMonitorState, markPromptSubmitted, resolvePromptProgressState } = await import(
    '../src/server/services/liveMonitor/liveMonitorState.ts'
  ));

  wfId = Number(
    db
      .prepare(`INSERT INTO workflows (name, api_workflow_json, workflow_hash) VALUES ('WF', '{}', 'wf-q-1')`)
      .run().lastInsertRowid
  );
  imgId = Number(
    db
      .prepare(
        `INSERT INTO images (filename, relative_path, file_size, file_mtime, content_hash, width, height, is_missing)
         VALUES ('src.png', 'src.png', 1000, '2026-11-29T00:00:00Z', 'hash_src_q', 1024, 1024, 0)`
      )
      .run().lastInsertRowid
  );
});

after(() => {
  resetLiveMonitorState();
  ctx?.cleanup();
});

describe('Ghost card queued progress isolation', () => {
  it('never leaks a running Inspector job percentage onto a newly queued Quick Gen job', () => {
    resetLiveMonitorState();
    clearJobTables();

    // Inspector Run Workflow is actively running at 62%
    db.prepare(
      `INSERT INTO reproduction_jobs (source_image_id, workflow_id, comfyui_prompt_id, status, submitted_at)
       VALUES (?, ?, 'pid-repro-running', 'running', datetime('now', '-20 seconds'))`
    ).run(imgId, wfId);

    // User queues a brand-new Quick Gen job while the Inspector job is still running
    const batchId = Number(
      db
        .prepare(`INSERT INTO generation_batches (workflow_id, total_count, width, height) VALUES (?, 1, 1024, 1536)`)
        .run(wfId).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO generation_items (batch_id, item_index, prompt, seed, comfyui_prompt_id, status, created_at)
       VALUES (?, 1, 'new quick gen prompt', '2001', 'pid-qg-queued', 'submitted', datetime('now'))`
    ).run(batchId);

    markPromptSubmitted('pid-qg-queued');
    liveMonitorState.lastQueueFetchMs = Date.now();
    liveMonitorState.runningCount = 1;
    liveMonitorState.queuedCount = 1;
    liveMonitorState.activePromptId = 'pid-repro-running';
    liveMonitorState.progressPercent = 62;
    liveMonitorState.runningPromptIds.add('pid-repro-running');
    liveMonitorState.promptProgressMap.set('pid-repro-running', 62);
    // Intentionally omit 'pid-qg-queued' from pendingPromptIds to simulate the pre-/queue-refresh window

    const ghosts = getActiveGhostItems();
    const reproGhost = ghosts.find((g) => g.comfyuiPromptId === 'pid-repro-running');
    const qgGhost = ghosts.find((g) => g.comfyuiPromptId === 'pid-qg-queued');

    assert.equal(reproGhost?.state, 'generating');
    assert.equal(reproGhost?.progressPercent, 62);
    assert.equal(qgGhost?.state, 'queued');
    assert.equal(qgGhost?.progressPercent, null);
  });

  it('never leaks an older running Inspector job percentage onto a newly queued Inspector job', () => {
    resetLiveMonitorState();
    clearJobTables();

    db.prepare(
      `INSERT INTO reproduction_jobs (source_image_id, workflow_id, comfyui_prompt_id, status, submitted_at)
       VALUES (?, ?, 'pid-repro-1', 'running', datetime('now', '-15 seconds'))`
    ).run(imgId, wfId);
    db.prepare(
      `INSERT INTO reproduction_jobs (source_image_id, workflow_id, comfyui_prompt_id, status, submitted_at)
       VALUES (?, ?, 'pid-repro-2', 'running', datetime('now'))`
    ).run(imgId, wfId);

    markPromptSubmitted('pid-repro-2');
    liveMonitorState.lastQueueFetchMs = Date.now();
    liveMonitorState.runningCount = 1;
    liveMonitorState.queuedCount = 1;
    liveMonitorState.progressPercent = 55;
    // Even if activePromptId & runningPromptIds aren't populated yet, fallback must pick oldest job #1, not newest #2
    const ghostsNoIds = getActiveGhostItems();
    const g1 = ghostsNoIds.find((g) => g.comfyuiPromptId === 'pid-repro-1');
    const g2 = ghostsNoIds.find((g) => g.comfyuiPromptId === 'pid-repro-2');
    assert.equal(g1?.state, 'generating');
    assert.equal(g1?.progressPercent, 55);
    assert.equal(g2?.state, 'queued');
    assert.equal(g2?.progressPercent, null);
  });

  it('never leaks a running external/upscale job percentage onto a newly queued Inspector job', () => {
    resetLiveMonitorState();
    clearJobTables();

    db.prepare(
      `INSERT INTO reproduction_jobs (source_image_id, workflow_id, comfyui_prompt_id, status, submitted_at)
       VALUES (?, ?, 'pid-repro-queued', 'running', datetime('now'))`
    ).run(imgId, wfId);

    markPromptSubmitted('pid-repro-queued');
    liveMonitorState.lastQueueFetchMs = Date.now();
    liveMonitorState.runningCount = 1;
    liveMonitorState.queuedCount = 1;
    liveMonitorState.activePromptId = 'pid-upscale-running';
    liveMonitorState.progressPercent = 48;
    liveMonitorState.runningPromptIds.add('pid-upscale-running');
    liveMonitorState.pendingPromptIds.add('pid-repro-queued');
    liveMonitorState.promptProgressMap.set('pid-upscale-running', 48);

    const ghosts = getActiveGhostItems();
    const upscaleGhost = ghosts.find((g) => g.comfyuiPromptId === 'pid-upscale-running');
    const reproGhost = ghosts.find((g) => g.comfyuiPromptId === 'pid-repro-queued');

    assert.equal(upscaleGhost?.state, 'generating');
    assert.equal(upscaleGhost?.progressPercent, 48);
    assert.equal(reproGhost?.state, 'queued');
    assert.equal(reproGhost?.progressPercent, null);
  });

  it('keeps pendingPromptIds strictly queued even if isFallbackActiveJob is true', () => {
    resetLiveMonitorState();
    liveMonitorState.runningCount = 1;
    liveMonitorState.progressPercent = 73;
    liveMonitorState.pendingPromptIds.add('pid-pending-only');

    const res = resolvePromptProgressState('pid-pending-only', 'submitted', false, true);
    assert.deepEqual(res, { cardState: 'queued', progressPercent: null });
  });
});
