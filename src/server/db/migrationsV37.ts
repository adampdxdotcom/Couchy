import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v37: adds `civitai_account_posts` to track reactions and comments
 * across all recent published Civitai posts for the authenticated creator (including
 * Model Upload showcase posts and direct Civitai uploads outside Image Inspector).
 */
export const migrationsV37: SchemaMigration[] = [
  {
    version: 37,
    name: 'civitai_account_posts_tracking',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_account_posts (
        civitai_post_id INTEGER PRIMARY KEY,
        username TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'civitai.com',
        primary_image_id INTEGER,
        published_url TEXT NOT NULL,
        thumbnail_url TEXT,
        image_count INTEGER NOT NULL DEFAULT 1,
        reaction_count INTEGER NOT NULL DEFAULT 0,
        heart_count INTEGER NOT NULL DEFAULT 0,
        like_count INTEGER NOT NULL DEFAULT 0,
        laugh_count INTEGER NOT NULL DEFAULT 0,
        cry_count INTEGER NOT NULL DEFAULT 0,
        comment_count INTEGER NOT NULL DEFAULT 0,
        seen_reaction_count INTEGER NOT NULL DEFAULT 0,
        seen_comment_count INTEGER NOT NULL DEFAULT 0,
        post_images_json TEXT,
        comments_json TEXT,
        post_created_at TEXT,
        stats_synced_at TEXT NOT NULL DEFAULT (datetime('now')),
        comments_synced_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_account_posts_user
        ON civitai_account_posts(username, post_created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_civitai_account_posts_unseen
        ON civitai_account_posts(reaction_count, seen_reaction_count, comment_count, seen_comment_count);
    `,
  },
];
