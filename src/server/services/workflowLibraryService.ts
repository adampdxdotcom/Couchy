import crypto from 'crypto';
import { db } from '../db.ts';
import { getExecutableApiGraph, getWorkflowDefaults } from './workflowCompilerService.ts';
import { getOrBuildStampedCatalog } from './stampedCatalogCache.ts';
import {
  applyPreferencesToGraph,
  extractPreferencesFromGraph,
  getBuiltInWorkflowByHash,
  loadBuiltInWorkflowDiskGraph,
  saveBuiltInWorkflowPreferences,
} from '../workflows/builtInWorkflowRegistry.ts';
import type { WorkflowLibraryItem } from '../../shared/types.ts';

export class WorkflowServiceError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

interface CachedWorkflowDefaults {
  stamp: string;
  defaultMegapixels: number | null;
  defaultAspectRatio: string | null;
  defaultSteps: number | null;
  defaultCheckpoint: string | null;
}

interface WorkflowSummaryRow {
  id: number;
  name: string;
  description: string | null;
  is_saved_library: number;
  is_default: number;
  has_visual: number;
  has_api: number;
  workflow_hash: string;
  created_at: string;
  updated_at: string;
  imageCount: number | null;
}

interface WorkflowCharacterLinkItem {
  id: number;
  name: string;
  roleLabel: string;
}

/** Raw SQLite row shape for `workflows`. */
export interface WorkflowTableRow {
  id: number;
  name: string;
  description: string;
  is_saved_library: number;
  is_default: number;
  visual_workflow_json: string | null;
  api_workflow_json: string | null;
  workflow_hash: string;
  created_at: string;
  updated_at: string;
}

const workflowDefaultsCache = new Map<number, CachedWorkflowDefaults>();

/**
 * Clears cached parsed workflow defaults (called after workflow edits or default changes).
 */
export function invalidateWorkflowDefaultsCache(workflowId?: number): void {
  if (workflowId !== undefined) {
    workflowDefaultsCache.delete(workflowId);
  } else {
    workflowDefaultsCache.clear();
  }
}

/**
 * Lists saved library workflows (or all extracted workflows when `savedOnly` is false)
 * with stamp-cached projection so startup never scans thousands of historical extracted rows.
 */
export function listWorkflowLibraryItems(options?: { savedOnly?: boolean }): WorkflowLibraryItem[] {
  const savedOnly = Boolean(options?.savedOnly);
  return getOrBuildStampedCatalog(savedOnly ? 'workflows:saved' : 'workflows:all', () => {
    const baseSelect = `
      SELECT
        w.id,
        w.name,
        w.description,
        w.is_saved_library,
        w.is_default,
        (w.visual_workflow_json IS NOT NULL AND w.visual_workflow_json != '') AS has_visual,
        (w.api_workflow_json IS NOT NULL AND w.api_workflow_json != '') AS has_api,
        w.workflow_hash,
        w.created_at,
        w.updated_at,
        COUNT(DISTINCT iw.image_id) AS imageCount
      FROM workflows w
      LEFT JOIN image_workflows iw ON iw.workflow_id = w.id
    `;

    let rows = db
      .prepare(
        savedOnly
          ? `${baseSelect}
             WHERE w.is_saved_library = 1 OR w.is_default = 1
             GROUP BY w.id
             ORDER BY w.is_default DESC, w.is_saved_library DESC, w.updated_at DESC`
          : `${baseSelect}
             GROUP BY w.id
             ORDER BY w.is_default DESC, w.is_saved_library DESC, w.updated_at DESC`
      )
      .all() as WorkflowSummaryRow[];

    // Graceful fallback for unseeded installs with zero saved workflows
    if (savedOnly && rows.length === 0) {
      rows = db
        .prepare(
          `${baseSelect}
           GROUP BY w.id
           ORDER BY w.updated_at DESC
           LIMIT 1`
        )
        .all() as WorkflowSummaryRow[];
    }

    const charRows = db
      .prepare(
        `SELECT cw.workflow_id AS workflowId, c.id, c.name, cw.role_label AS roleLabel
         FROM character_workflows cw
         JOIN characters c ON c.id = cw.character_id`
      )
      .all() as Array<WorkflowCharacterLinkItem & { workflowId: number }>;
    const charsByWf = new Map<number, WorkflowCharacterLinkItem[]>();
    for (const cr of charRows) {
      const { workflowId, ...rest } = cr;
      const arr = charsByWf.get(workflowId) || [];
      arr.push(rest);
      charsByWf.set(workflowId, arr);
    }

    return rows.map((r) => {
      const wfId = Number(r.id);
      let defaultMegapixels: number | null = null;
      let defaultAspectRatio: string | null = null;
      let defaultSteps: number | null = null;
      let defaultCheckpoint: string | null = null;

      if ((r.is_default || r.is_saved_library) && (r.has_api || r.has_visual)) {
        const stamp = `${r.workflow_hash || ''}|${r.updated_at || ''}`;
        const cached = workflowDefaultsCache.get(wfId);
        if (cached && cached.stamp === stamp) {
          defaultMegapixels = cached.defaultMegapixels;
          defaultAspectRatio = cached.defaultAspectRatio;
          defaultSteps = cached.defaultSteps;
          defaultCheckpoint = cached.defaultCheckpoint;
        } else {
          try {
            const wfDefaults = getWorkflowDefaults(wfId);
            defaultMegapixels = wfDefaults.defaultMegapixels ?? null;
            defaultAspectRatio = wfDefaults.defaultAspectRatio ?? null;
            defaultSteps = wfDefaults.defaultSteps ?? null;
            defaultCheckpoint = wfDefaults.defaultCheckpoint ?? null;
            workflowDefaultsCache.set(wfId, {
              stamp,
              defaultMegapixels,
              defaultAspectRatio,
              defaultSteps,
              defaultCheckpoint,
            });
          } catch {
            // ignore unparseable workflow defaults
          }
        }
      }
      return {
        id: r.id,
        name: r.name,
        description: r.description || '',
        isSavedLibrary: Boolean(r.is_saved_library),
        isDefault: Boolean(r.is_default),
        hasVisualWorkflow: Boolean(r.has_visual),
        hasApiWorkflow: Boolean(r.has_api),
        workflowHash: r.workflow_hash,
        imageCount: Number(r.imageCount || 0),
        characters: charsByWf.get(r.id) || [],
        defaultMegapixels,
        defaultAspectRatio,
        defaultSteps,
        defaultCheckpoint,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
  });
}

/**
 * Fetches a single workflow record. Built-in studio workflows always return the live
 * disk JSON overlaid with saved user preferences so the Workflow Tab stays in sync with disk.
 */
export function getWorkflowRecordById(wfId: number): WorkflowTableRow {
  const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wfId) as
    | WorkflowTableRow
    | undefined;
  if (!wf) {
    throw new WorkflowServiceError(404, 'Workflow not found');
  }
  const isBuiltIn = Boolean(getBuiltInWorkflowByHash(wf.workflow_hash));
  if (isBuiltIn || !wf.api_workflow_json) {
    const liveGraph = getExecutableApiGraph(wf);
    if (liveGraph) {
      wf.api_workflow_json = JSON.stringify(liveGraph, null, 2);
    }
  }
  return wf;
}

/**
 * Promotes the target workflow as the primary default across Quick Gen and Generation Studio.
 */
export function setDefaultWorkflow(wfId: number): WorkflowTableRow | undefined {
  const existing = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wfId) as
    | WorkflowTableRow
    | undefined;
  if (!existing) {
    throw new WorkflowServiceError(404, 'Workflow not found');
  }

  const tx = db.transaction(() => {
    db.prepare('UPDATE workflows SET is_default = 0 WHERE is_default = 1').run();
    db.prepare(
      "UPDATE workflows SET is_default = 1, is_saved_library = 1, updated_at = datetime('now') WHERE id = ?"
    ).run(wfId);
  });
  tx();
  invalidateWorkflowDefaultsCache();

  return db.prepare('SELECT * FROM workflows WHERE id = ?').get(wfId) as
    | WorkflowTableRow
    | undefined;
}

/**
 * Validates and saves or updates a workflow in the Independent Workflow Library.
 */
export function saveOrUpdateWorkflow(input: {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  visualWorkflowJson?: unknown;
  apiWorkflowJson?: unknown;
  isDefault?: unknown;
}): WorkflowTableRow {
  const { id, name, description, visualWorkflowJson, apiWorkflowJson, isDefault } = input;

  if (id) {
    const wfId = Number(id);
    const current = db.prepare('SELECT * FROM workflows WHERE id = ?').get(wfId) as
      | WorkflowTableRow
      | undefined;
    if (!current) {
      throw new WorkflowServiceError(404, 'Workflow not found');
    }

    const nextName = name !== undefined ? String(name || 'Saved Workflow').trim() : current.name;
    const nextDesc = description !== undefined ? String(description || '') : current.description;
    const nextVisual =
      visualWorkflowJson !== undefined ? visualWorkflowJson : current.visual_workflow_json;
    const nextApi = apiWorkflowJson !== undefined ? apiWorkflowJson : current.api_workflow_json;

    let parsedApiGraph: Record<string, any> | null = null;
    if (typeof nextApi === 'string' && nextApi.trim()) {
      try {
        parsedApiGraph = JSON.parse(nextApi);
      } catch {
        throw new WorkflowServiceError(400, 'API Workflow JSON is not valid JSON');
      }
    }
    if (typeof nextVisual === 'string' && nextVisual.trim()) {
      try {
        JSON.parse(nextVisual);
      } catch {
        throw new WorkflowServiceError(400, 'Visual Workflow JSON is not valid JSON');
      }
    }

    // For built-in workflows, persist user parameter overrides into app_settings
    // and re-hydrate from disk JSON so the file on disk remains structural source of truth.
    const builtInDef = getBuiltInWorkflowByHash(current.workflow_hash);
    let finalApiJson = nextApi;
    if (builtInDef && parsedApiGraph && typeof parsedApiGraph === 'object') {
      const extractedPrefs = extractPreferencesFromGraph(parsedApiGraph);
      const savedPrefs = saveBuiltInWorkflowPreferences(builtInDef.workflowHash, extractedPrefs);
      const diskGraph = loadBuiltInWorkflowDiskGraph(builtInDef);
      if (diskGraph) {
        finalApiJson = JSON.stringify(applyPreferencesToGraph(diskGraph, savedPrefs), null, 2);
      }
    }

    const tx = db.transaction(() => {
      if (isDefault) {
        db.prepare('UPDATE workflows SET is_default = 0 WHERE is_default = 1').run();
      }
      const nextDefault = isDefault !== undefined ? (isDefault ? 1 : 0) : current.is_default;

      db.prepare(
        `UPDATE workflows
         SET name = ?,
             description = ?,
             visual_workflow_json = ?,
             api_workflow_json = ?,
             is_saved_library = 1,
             is_default = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextName, nextDesc, nextVisual, finalApiJson, nextDefault, wfId);
    });
    tx();
    invalidateWorkflowDefaultsCache(wfId);

    const updated = getWorkflowRecordById(wfId);
    if (!updated) {
      throw new WorkflowServiceError(404, 'Workflow not found after update');
    }
    return updated;
  }

  if (!visualWorkflowJson && !apiWorkflowJson) {
    throw new WorkflowServiceError(400, 'Provide visual or API workflow JSON');
  }

  const wfHash = crypto
    .createHash('sha256')
    .update((visualWorkflowJson || '') + '||' + (apiWorkflowJson || ''))
    .digest('hex');

  const tx = db.transaction(() => {
    if (isDefault) {
      db.prepare('UPDATE workflows SET is_default = 0 WHERE is_default = 1').run();
    }
    db.prepare(
      `INSERT INTO workflows (name, description, is_saved_library, is_default, visual_workflow_json, api_workflow_json, workflow_hash)
       VALUES (?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(workflow_hash) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         visual_workflow_json = COALESCE(excluded.visual_workflow_json, workflows.visual_workflow_json),
         api_workflow_json = COALESCE(excluded.api_workflow_json, workflows.api_workflow_json),
         is_saved_library = 1,
         is_default = CASE WHEN excluded.is_default = 1 THEN 1 ELSE workflows.is_default END,
         updated_at = datetime('now')`
    ).run(
      String(name || `Workflow ${wfHash.slice(0, 8)}`),
      String(description || ''),
      isDefault ? 1 : 0,
      visualWorkflowJson || null,
      apiWorkflowJson || null,
      wfHash
    );
  });
  tx();
  invalidateWorkflowDefaultsCache();

  const saved = db.prepare('SELECT * FROM workflows WHERE workflow_hash = ?').get(wfHash) as
    | WorkflowTableRow
    | undefined;
  if (!saved) {
    throw new WorkflowServiceError(500, 'Workflow could not be loaded after save');
  }
  return saved;
}
