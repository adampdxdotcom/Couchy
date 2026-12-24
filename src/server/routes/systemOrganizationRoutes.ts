import { Router } from 'express';
import { db } from '../db.ts';
import { getErrorMessage } from '../utils/httpError.ts';

interface SavedSearchDbRow {
  id: number;
  name: string;
  query_string: string;
  filter_json: string | null;
  created_at: string;
}

export const systemOrganizationRouter = Router();

/**
 * GET /api/organization/meta
 * Returns all tags, collections, checkpoints, and saved searches for filter bars.
 */
systemOrganizationRouter.get('/organization/meta', (_req, res) => {
  const tags = db
    .prepare(
      `SELECT t.*, COUNT(it.image_content_hash) AS imageCount
       FROM tags t
       LEFT JOIN image_tags it ON it.tag_id = t.id
       GROUP BY t.id ORDER BY t.name ASC`
    )
    .all();

  const collections = db
    .prepare(
      `SELECT c.*, COUNT(ci.image_content_hash) AS imageCount
       FROM collections c
       LEFT JOIN collection_images ci ON ci.collection_id = c.id
       GROUP BY c.id ORDER BY c.name ASC`
    )
    .all();

  const checkpoints = db
    .prepare(
      `SELECT DISTINCT checkpoint_name AS name
       FROM image_metadata
       WHERE checkpoint_name IS NOT NULL AND checkpoint_name != ''
       ORDER BY checkpoint_name ASC`
    )
    .all() as { name: string }[];

  const savedSearches = (
    db.prepare('SELECT * FROM saved_searches ORDER BY created_at DESC').all() as SavedSearchDbRow[]
  ).map((s) => ({
    id: s.id,
    name: s.name,
    queryString: s.query_string,
    filterJson: JSON.parse(s.filter_json || '{}'),
    createdAt: s.created_at,
  }));

  res.json({
    tags,
    collections,
    checkpoints: checkpoints.map((c) => c.name),
    savedSearches,
  });
});

/**
 * POST /api/organization/collections
 */
systemOrganizationRouter.post('/organization/collections', (req, res) => {
  try {
    const { name, description } = (req.body || {}) as { name?: unknown; description?: unknown };
    if (!name || !String(name).trim()) {
      res.status(400).json({ error: 'Collection name is required' });
      return;
    }
    const info = db
      .prepare('INSERT INTO collections (name, description) VALUES (?, ?)')
      .run(String(name).trim(), String(description || ''));
    res.json({ id: Number(info.lastInsertRowid), name: String(name).trim() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to create collection') });
  }
});

/**
 * PATCH /api/organization/collections/:id
 * Renames an existing collection.
 */
systemOrganizationRouter.patch('/organization/collections/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid collection ID' });
      return;
    }
    const { name } = (req.body || {}) as { name?: unknown };
    const trimmed = typeof name === 'string' ? name.trim().slice(0, 80) : '';
    if (!trimmed) {
      res.status(400).json({ error: 'Collection name is required' });
      return;
    }
    const info = db
      .prepare('UPDATE collections SET name = ? WHERE id = ?')
      .run(trimmed, id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Collection not found' });
      return;
    }
    res.json({ id, name: trimmed });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to rename collection') });
  }
});

/**
 * DELETE /api/organization/collections/:id
 */
systemOrganizationRouter.delete('/organization/collections/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid collection ID' });
    return;
  }
  db.prepare('DELETE FROM collections WHERE id = ?').run(id);
  res.json({ ok: true });
});

/**
 * POST /api/organization/tags
 */
systemOrganizationRouter.post('/organization/tags', (req, res) => {
  try {
    const { name, color } = (req.body || {}) as { name?: unknown; color?: unknown };
    if (!name || !String(name).trim()) {
      res.status(400).json({ error: 'Tag name is required' });
      return;
    }
    const info = db
      .prepare('INSERT INTO tags (name, color) VALUES (?, ?)')
      .run(String(name).trim(), typeof color === 'string' && color ? color : '#6366f1');
    res.json({ id: Number(info.lastInsertRowid), name: String(name).trim() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to create tag') });
  }
});

/**
 * POST /api/organization/saved-searches
 */
systemOrganizationRouter.post('/organization/saved-searches', (req, res) => {
  try {
    const { name, queryString, filterJson } = (req.body || {}) as {
      name?: unknown;
      queryString?: unknown;
      filterJson?: unknown;
    };
    if (!name || !String(name).trim()) {
      res.status(400).json({ error: 'Saved search name is required' });
      return;
    }
    db.prepare(
      `INSERT INTO saved_searches (name, query_string, filter_json)
       VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         query_string = excluded.query_string,
         filter_json = excluded.filter_json`
    ).run(String(name).trim(), String(queryString || ''), JSON.stringify(filterJson || {}));
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to save search') });
  }
});

/**
 * DELETE /api/organization/saved-searches/:id
 */
systemOrganizationRouter.delete('/organization/saved-searches/:id', (req, res) => {
  db.prepare('DELETE FROM saved_searches WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});
