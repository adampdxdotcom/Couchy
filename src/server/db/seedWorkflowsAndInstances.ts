import type Database from 'better-sqlite3';
import { appConfig } from '../config.ts';
import {
  BUILT_IN_WORKFLOWS,
  applyPreferencesToGraph,
  extractPreferencesFromGraph,
  getBuiltInWorkflowPreferences,
  loadBuiltInWorkflowDiskGraph,
  saveBuiltInWorkflowPreferences,
  validateBuiltInWorkflows,
} from '../workflows/builtInWorkflowRegistry.ts';

/**
 * Idempotently seeds the default ComfyUI instance and all registered built-in studio
 * workflows from disk JSON, migrating any legacy DB user preferences into `app_settings`
 * and running startup `COUCHY:*` tag validation.
 */
export function seedWorkflowsAndInstances(db: Database.Database): void {
  // Ensure default ComfyUI instance record exists
  const existingInstance = db.prepare('SELECT id FROM comfyui_instances WHERE is_default = 1').get();
  if (!existingInstance) {
    db.prepare('INSERT INTO comfyui_instances (name, base_url, is_default) VALUES (?, ?, 1)').run(
      'Primary ComfyUI',
      appConfig.comfyuiUrl
    );
  }

  // Startup sanity check: verify every built-in workflow JSON on disk has its required COUCHY:* tags
  validateBuiltInWorkflows();

  let primaryWorkflowId: number | null = null;

  for (const def of BUILT_IN_WORKFLOWS) {
    const diskGraph = loadBuiltInWorkflowDiskGraph(def);
    if (!diskGraph) continue;

    // Migrate ancient placeholder row to the primary Krea 2 workflow hash if present
    const legacyPlaceholder =
      def.workflowHash === 'default-krea2-turbo-workflow'
        ? (db
            .prepare("SELECT id FROM workflows WHERE workflow_hash = 'default-couchy-character-lora-workflow'")
            .get() as { id: number } | undefined)
        : undefined;

    const existingRow = db
      .prepare('SELECT id, api_workflow_json FROM workflows WHERE workflow_hash = ?')
      .get(def.workflowHash) as { id: number; api_workflow_json?: string | null } | undefined;

    // One-time migration: preserve any user-chosen UNET/settings from legacy DB JSON into app_settings
    const hasSavedPrefs = Boolean(
      db
        .prepare('SELECT 1 FROM app_settings WHERE key = ?')
        .get(`workflow_prefs:${def.workflowHash}`)
    );
    if (existingRow?.api_workflow_json && !hasSavedPrefs) {
      try {
        const legacyGraph = JSON.parse(existingRow.api_workflow_json);
        if (legacyGraph && typeof legacyGraph === 'object' && !Array.isArray(legacyGraph.nodes)) {
          const extracted = extractPreferencesFromGraph(legacyGraph);
          if (Object.keys(extracted).length > 0) {
            saveBuiltInWorkflowPreferences(def.workflowHash, extracted, db);
          }
        }
      } catch {
        // Ignore unparseable legacy JSON
      }
    }

    const prefs = getBuiltInWorkflowPreferences(def.workflowHash, db);
    const hydratedJson = JSON.stringify(applyPreferencesToGraph(diskGraph, prefs), null, 2);

    if (legacyPlaceholder && !existingRow) {
      db.prepare(`
        UPDATE workflows
        SET name = ?, description = ?, api_workflow_json = ?, workflow_hash = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(def.name, def.description, hydratedJson, def.workflowHash, legacyPlaceholder.id);
      if (primaryWorkflowId === null) primaryWorkflowId = legacyPlaceholder.id;
    } else if (!existingRow) {
      const info = db.prepare(`
        INSERT INTO workflows (name, description, is_saved_library, api_workflow_json, workflow_hash)
        VALUES (?, ?, 1, ?, ?)
      `).run(def.name, def.description, hydratedJson, def.workflowHash);
      if (primaryWorkflowId === null) primaryWorkflowId = Number(info.lastInsertRowid);
    } else {
      // Keep the DB mirror synced with the disk JSON structure + saved user preferences
      db.prepare(`
        UPDATE workflows
        SET description = ?, api_workflow_json = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(def.description, hydratedJson, existingRow.id);
      if (primaryWorkflowId === null) primaryWorkflowId = existingRow.id;
    }
  }

  // Ensure at least one workflow is marked as default
  const anyDefaultWf = db
    .prepare('SELECT id FROM workflows WHERE is_default = 1 LIMIT 1')
    .get() as { id: number } | undefined;
  if (!anyDefaultWf) {
    const defaultWf = db
      .prepare(
        "SELECT id FROM workflows WHERE workflow_hash = 'default-krea2-turbo-workflow' OR id = 1 LIMIT 1"
      )
      .get() as { id: number } | undefined;
    const targetDefaultId = defaultWf?.id ?? primaryWorkflowId ?? 1;
    db.prepare('UPDATE workflows SET is_default = 1 WHERE id = ?').run(targetDefaultId);
  }
}
