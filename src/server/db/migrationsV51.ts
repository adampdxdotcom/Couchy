import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V51: Adds persistent tables for Civitai strategic Campaigns,
 * auto-verified quests, and Local LLM Coach check-in briefings.
 */
export const migrationsV51: SchemaMigration[] = [
  {
    version: 51,
    name: 'civitai_campaigns_quests_and_checkins',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slot TEXT NOT NULL DEFAULT 'primary',
        title TEXT NOT NULL,
        archetype TEXT NOT NULL,
        metric_kind TEXT NOT NULL,
        coach_tone TEXT NOT NULL DEFAULT 'tactical',
        status TEXT NOT NULL DEFAULT 'active',
        target_domain TEXT,
        target_leaderboard_id TEXT,
        target_leaderboard_title TEXT,
        target_model_id TEXT,
        target_model_name TEXT,
        target_character_name TEXT,
        baseline_value REAL NOT NULL DEFAULT 0,
        target_value REAL NOT NULL DEFAULT 0,
        final_value REAL,
        duration_days INTEGER NOT NULL DEFAULT 14,
        starts_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        completed_at TEXT,
        schedule_notes TEXT,
        mvp_summary_json TEXT,
        debrief_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_campaigns_status_slot
        ON civitai_campaigns(status, slot, created_at DESC);

      CREATE TABLE IF NOT EXISTS civitai_campaign_quests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id INTEGER NOT NULL REFERENCES civitai_campaigns(id) ON DELETE CASCADE,
        quest_type TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        target_count INTEGER NOT NULL DEFAULT 1,
        params_json TEXT NOT NULL DEFAULT '{}',
        action_tab TEXT NOT NULL DEFAULT 'schedule',
        source TEXT NOT NULL DEFAULT 'template',
        manual_completed INTEGER NOT NULL DEFAULT 0,
        frozen_current_count INTEGER,
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_campaign_quests_campaign
        ON civitai_campaign_quests(campaign_id, id ASC);

      CREATE TABLE IF NOT EXISTS civitai_campaign_checkins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id INTEGER NOT NULL REFERENCES civitai_campaigns(id) ON DELETE CASCADE,
        coach_tone TEXT NOT NULL DEFAULT 'tactical',
        pace_status TEXT NOT NULL DEFAULT 'on_pace',
        progress_pct REAL NOT NULL DEFAULT 0,
        headline TEXT NOT NULL,
        summary TEXT NOT NULL,
        actions_json TEXT NOT NULL DEFAULT '[]',
        proposed_quests_json TEXT NOT NULL DEFAULT '[]',
        llm_model TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_campaign_checkins_campaign
        ON civitai_campaign_checkins(campaign_id, created_at DESC);
    `,
  },
];
