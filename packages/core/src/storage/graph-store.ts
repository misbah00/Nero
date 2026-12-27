import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newId } from '../util/ids.js';

/**
 * Dual-Graph store for offensive engagements:
 *
 *   Asset Graph (global ground truth, shared across tasks)
 *     companies / company_scope / assets (root_domain → subdomain → ip → service → app → endpoint)
 *     Deterministic dedup keys + parent/child hierarchy computed in code.
 *
 *   Exploration Graph (per-task reasoning chain)
 *     explorations / exploration_nodes (goal|intent|fact|finding|hint)
 *     exploration_edges (spawns|derived_from|yields|proves|blocks)
 *     exploration_anchors (node_id ↔ asset_id)
 *     activity (step-level execution trace, searchable across workers)
 *
 * Anchors tie intents/facts/findings to concrete assets, powering coverage
 * lookup in both directions without conflating "what exists" with "what was tried".
 */

export type AssetKind = 'root_domain' | 'subdomain' | 'ip' | 'service' | 'app' | 'endpoint';
export type NodeKind = 'goal' | 'intent' | 'fact' | 'finding' | 'hint';
export type EdgeKind = 'spawns' | 'derived_from' | 'yields' | 'proves' | 'blocks';
export type NodeStatus = 'open' | 'in_progress' | 'done' | 'blocked' | 'negative';

export interface Asset {
  id: string;
  company_id: string | null;
  kind: AssetKind;
  value: string;
  parent_id: string | null;
  dedup_key: string;
  scope: string | null;
  first_seen: string;
  last_seen: string;
  meta: Record<string, unknown>;
}

export interface ExplorationNode {
  id: string;
  exploration_id: string;
  kind: NodeKind;
  title: string;
  body: string;
  status: NodeStatus;
  severity: string | null;
  verdict: string | null;
  evidence_ids: string;
  created_at: string;
  updated_at: string;
}

export interface ExplorationEdge {
  id: string;
  exploration_id: string;
  from_node: string;
  to_node: string;
  kind: EdgeKind;
  created_at: string;
}

export interface ExplorationAnchor {
  id: string;
  exploration_id: string;
  node_id: string;
  asset_id: string;
  created_at: string;
}

export interface Activity {
  id: string;
  exploration_id: string;
  node_id: string | null;
  worker: string | null;
  tool: string | null;
  action: string;
  detail: string;
  evidence_id: string | null;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS company_scope (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  in_scope INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (company_id, asset_id)
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  parent_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
  dedup_key TEXT NOT NULL UNIQUE,
  scope TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_assets_parent ON assets(parent_id);
CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);
CREATE INDEX IF NOT EXISTS idx_assets_company ON assets(company_id);

CREATE TABLE IF NOT EXISTS explorations (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exploration_nodes (
  id TEXT PRIMARY KEY,
  exploration_id TEXT NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  severity TEXT,
  verdict TEXT,
  evidence_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_exploration ON exploration_nodes(exploration_id, kind);
CREATE TABLE IF NOT EXISTS exploration_edges (
  id TEXT PRIMARY KEY,
  exploration_id TEXT NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
  from_node TEXT NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
  to_node TEXT NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (from_node, to_node, kind)
);
CREATE INDEX IF NOT EXISTS idx_edges_from ON exploration_edges(from_node);
CREATE INDEX IF NOT EXISTS idx_edges_to ON exploration_edges(to_node);
CREATE TABLE IF NOT EXISTS exploration_anchors (
  id TEXT PRIMARY KEY,
  exploration_id TEXT NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (node_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_anchors_asset ON exploration_anchors(asset_id);
CREATE INDEX IF NOT EXISTS idx_anchors_node ON exploration_anchors(node_id);
CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  exploration_id TEXT NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES exploration_nodes(id) ON DELETE SET NULL,
  worker TEXT,
  tool TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  evidence_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_exploration ON activity(exploration_id, created_at);
CREATE INDEX IF NOT EXISTS idx_activity_detail ON activity(exploration_id, action);
`;

const ASSET_ORDER: Record<AssetKind, number> = {
  root_domain: 0, subdomain: 1, ip: 2, service: 3, app: 4, endpoint: 5,
};

function now(): string {
  return new Date().toISOString();
}

function parseJson(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try { return JSON.parse(value) as Record<string, unknown>; } catch { return {}; }
}

/** Deterministic dedup key: company + kind + normalized value + parent. */
export function assetDedupKey(companyId: string | null, kind: AssetKind, value: string, parentId?: string | null): string {
  return createHash('sha256').update(`${companyId ?? ''}\0${kind}\0${value.trim().toLowerCase()}\0${parentId ?? ''}`).digest('hex').slice(0, 24);
}

export class GraphStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (file !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
  }

  close(): void { this.db.close(); }

  // ── Asset graph ────────────────────────────────────────────────────────────

  upsertCompany(name: string): { id: string; name: string } {
    const clean = name.trim().toLowerCase();
    this.db.prepare('INSERT OR IGNORE INTO companies (id, name, created_at) VALUES (?, ?, ?)').run(newId(), clean, now());
    const row = this.db.prepare('SELECT id, name FROM companies WHERE name = ?').get(clean) as { id: string; name: string };
    return row;
  }

  addAsset(input: {
    company?: string | null;
    companyId?: string | null;
    kind: AssetKind;
    value: string;
    parentId?: string | null;
    scope?: string | null;
    meta?: Record<string, unknown>;
  }): { asset: Asset; created: boolean } {
    const companyId = input.companyId ?? (input.company ? this.upsertCompany(input.company).id : null);
    const value = input.value.trim();
    if (!value) throw new Error('asset value is required');
    let parentId = input.parentId ?? null;
    if (parentId) {
      const parent = this.getAsset(parentId);
      if (!parent) throw new Error(`parent asset not found: ${parentId}`);
      if (ASSET_ORDER[parent.kind] >= ASSET_ORDER[input.kind]) {
        throw new Error(`invalid hierarchy: ${parent.kind} cannot parent ${input.kind}`);
      }
    }
    const key = assetDedupKey(companyId, input.kind, value, parentId);
    const existing = this.db.prepare('SELECT * FROM assets WHERE dedup_key = ?').get(key) as Record<string, unknown> | undefined;
    const ts = now();
    if (existing) {
      const mergedMeta = { ...parseJson(existing.meta as string), ...(input.meta ?? {}) };
      this.db.prepare('UPDATE assets SET last_seen = ?, meta = ?, scope = COALESCE(?, scope) WHERE id = ?')
        .run(ts, JSON.stringify(mergedMeta), input.scope ?? null, existing.id as string);
      return { asset: this.getAsset(existing.id as string)!, created: false };
    }
    const id = newId();
    this.db.prepare(`INSERT INTO assets (id, company_id, kind, value, parent_id, dedup_key, scope, first_seen, last_seen, meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, companyId, input.kind, value, parentId, key, input.scope ?? null, ts, ts, JSON.stringify(input.meta ?? {}));
    return { asset: this.getAsset(id)!, created: true };
  }

  getAsset(id: string): Asset | undefined {
    const r = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.toAsset(r) : undefined;
  }

  listAssets(filter?: { company?: string; kind?: AssetKind; parentId?: string }): Asset[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.company) {
      clauses.push('company_id = (SELECT id FROM companies WHERE name = ?)');
      params.push(filter.company.toLowerCase());
    }
    if (filter?.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    if (filter?.parentId) { clauses.push('parent_id = ?'); params.push(filter.parentId); }
    const sql = `SELECT * FROM assets${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY kind, value`;
    return (this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>).map((r) => this.toAsset(r));
  }

  private toAsset(r: Record<string, unknown>): Asset {
    return {
      id: r.id as string, company_id: (r.company_id as string) ?? null,
      kind: r.kind as AssetKind, value: r.value as string,
      parent_id: (r.parent_id as string) ?? null, dedup_key: r.dedup_key as string,
      scope: (r.scope as string) ?? null, first_seen: r.first_seen as string,
      last_seen: r.last_seen as string, meta: parseJson(r.meta as string),
    };
  }

  // ── Exploration graph ──────────────────────────────────────────────────────

  createExploration(input: { target: string; title?: string; company?: string }): { id: string; target: string; title: string; status: string; created_at: string; updated_at: string } {
    const id = newId();
    const ts = now();
    const companyId = input.company ? this.upsertCompany(input.company).id : null;
    const title = input.title ?? `Exploration of ${input.target}`;
    this.db.prepare('INSERT INTO explorations (id, target, company_id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.target, companyId, title, 'open', ts, ts);
    return this.getExploration(id)!;
  }

  getExploration(id: string) {
    return this.db.prepare('SELECT * FROM explorations WHERE id = ?').get(id) as
      { id: string; target: string; title: string; status: string; created_at: string; updated_at: string } | undefined;
  }

  listExplorations(): Array<{ id: string; target: string; title: string; status: string; created_at: string; updated_at: string }> {
    return this.db.prepare('SELECT * FROM explorations ORDER BY updated_at DESC').all() as Array<{
      id: string; target: string; title: string; status: string; created_at: string; updated_at: string;
    }>;
  }

  addNode(input: {
    explorationId: string;
    kind: NodeKind;
    title: string;
    body?: string;
    status?: NodeStatus;
    severity?: string | null;
    verdict?: string | null;
    evidenceIds?: string[];
    assetIds?: string[];
  }): ExplorationNode {
    if (!this.getExploration(input.explorationId)) throw new Error(`exploration not found: ${input.explorationId}`);
    const id = newId();
    const ts = now();
    this.db.prepare(`INSERT INTO exploration_nodes
      (id, exploration_id, kind, title, body, status, severity, verdict, evidence_ids, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.explorationId, input.kind, input.title, input.body ?? '', input.status ?? 'open',
        input.severity ?? null, input.verdict ?? null, JSON.stringify(input.evidenceIds ?? []), ts, ts);
    for (const assetId of input.assetIds ?? []) this.addAnchor(input.explorationId, id, assetId);
    this.touch(input.explorationId);
    return this.getNode(id)!;
  }

  getNode(id: string): ExplorationNode | undefined {
    const r = this.db.prepare('SELECT * FROM exploration_nodes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.toNode(r) : undefined;
  }

  updateNode(id: string, patch: { status?: NodeStatus; title?: string; body?: string; severity?: string | null; verdict?: string | null; evidenceIds?: string[] }): ExplorationNode {
    const cur = this.getNode(id);
    if (!cur) throw new Error(`node not found: ${id}`);
    this.db.prepare(`UPDATE exploration_nodes SET title = ?, body = ?, status = ?, severity = ?, verdict = ?, evidence_ids = ?, updated_at = ? WHERE id = ?`)
      .run(patch.title ?? cur.title, patch.body ?? cur.body, patch.status ?? cur.status,
        patch.severity !== undefined ? patch.severity : cur.severity,
        patch.verdict !== undefined ? patch.verdict : cur.verdict,
        patch.evidenceIds ? JSON.stringify(patch.evidenceIds) : cur.evidence_ids,
        now(), id);
    this.touch(cur.exploration_id);
    return this.getNode(id)!;
  }

  private toNode(r: Record<string, unknown>): ExplorationNode {
    return {
      id: r.id as string, exploration_id: r.exploration_id as string,
      kind: r.kind as NodeKind, title: r.title as string, body: r.body as string,
      status: r.status as NodeStatus, severity: (r.severity as string) ?? null,
      verdict: (r.verdict as string) ?? null, evidence_ids: r.evidence_ids as string,
      created_at: r.created_at as string, updated_at: r.updated_at as string,
    };
  }

  listNodes(explorationId: string, filter?: { kind?: NodeKind; status?: NodeStatus }): ExplorationNode[] {
    const clauses = ['exploration_id = ?'];
    const params: string[] = [explorationId];
    if (filter?.kind) { clauses.push('kind = ?'); params.push(filter.kind); }
    if (filter?.status) { clauses.push('status = ?'); params.push(filter.status); }
    return (this.db.prepare(`SELECT * FROM exploration_nodes WHERE ${clauses.join(' AND ')} ORDER BY created_at`).all(...params) as Array<Record<string, unknown>>)
      .map((r) => this.toNode(r));
  }

  addEdge(explorationId: string, fromNode: string, toNode: string, kind: EdgeKind): ExplorationEdge {
    const from = this.getNode(fromNode);
    const to = this.getNode(toNode);
    if (!from || !to || from.exploration_id !== explorationId || to.exploration_id !== explorationId) {
      throw new Error('both edge endpoints must exist in the same exploration');
    }
    const id = newId();
    const ts = now();
    this.db.prepare('INSERT OR IGNORE INTO exploration_edges (id, exploration_id, from_node, to_node, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, explorationId, fromNode, toNode, kind, ts);
    this.touch(explorationId);
    const row = this.db.prepare('SELECT * FROM exploration_edges WHERE from_node = ? AND to_node = ? AND kind = ?')
      .get(fromNode, toNode, kind) as Record<string, unknown>;
    return {
      id: row.id as string, exploration_id: explorationId, from_node: fromNode,
      to_node: toNode, kind, created_at: row.created_at as string,
    };
  }

  listEdges(explorationId: string): ExplorationEdge[] {
    return (this.db.prepare('SELECT * FROM exploration_edges WHERE exploration_id = ? ORDER BY created_at').all(explorationId) as unknown as Array<Record<string, unknown>>)
      .map((r) => ({
        id: r.id as string, exploration_id: r.exploration_id as string,
        from_node: r.from_node as string, to_node: r.to_node as string,
        kind: r.kind as EdgeKind, created_at: r.created_at as string,
      }));
  }

  addAnchor(explorationId: string, nodeId: string, assetId: string): ExplorationAnchor {
    const node = this.getNode(nodeId);
    const asset = this.getAsset(assetId);
    if (!node || node.exploration_id !== explorationId) throw new Error(`node not found in exploration: ${nodeId}`);
    if (!asset) throw new Error(`asset not found: ${assetId}`);
    const ts = now();
    this.db.prepare('INSERT OR IGNORE INTO exploration_anchors (id, exploration_id, node_id, asset_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(newId(), explorationId, nodeId, assetId, ts);
    const row = this.db.prepare('SELECT * FROM exploration_anchors WHERE node_id = ? AND asset_id = ?').get(nodeId, assetId) as Record<string, unknown>;
    return { id: row.id as string, exploration_id: explorationId, node_id: nodeId, asset_id: assetId, created_at: row.created_at as string };
  }

  listAnchors(explorationId: string): ExplorationAnchor[] {
    return (this.db.prepare('SELECT * FROM exploration_anchors WHERE exploration_id = ?').all(explorationId) as unknown as Array<Record<string, unknown>>)
      .map((r) => ({
        id: r.id as string, exploration_id: r.exploration_id as string,
        node_id: r.node_id as string, asset_id: r.asset_id as string,
        created_at: r.created_at as string,
      }));
  }

  /** Forward lookup: assets targeted by a node. */
  assetsForNode(nodeId: string): Asset[] {
    return (this.db.prepare('SELECT a.* FROM assets a JOIN exploration_anchors x ON x.asset_id = a.id WHERE x.node_id = ? ORDER BY a.kind, a.value')
      .all(nodeId) as Array<Record<string, unknown>>).map((r) => this.toAsset(r));
  }

  /** Reverse lookup: nodes that touched an asset (coverage), with their lineage. */
  nodesForAsset(assetId: string): Array<ExplorationNode & { anchors: string[] }> {
    const rows = this.db.prepare('SELECT DISTINCT n.* FROM exploration_nodes n JOIN exploration_anchors x ON x.node_id = n.id WHERE x.asset_id = ? ORDER BY n.created_at')
      .all(assetId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ ...this.toNode(r), anchors: [assetId] }));
  }

  addActivity(input: {
    explorationId: string;
    nodeId?: string | null;
    worker?: string | null;
    tool?: string | null;
    action: string;
    detail?: string;
    evidenceId?: string | null;
  }): Activity {
    const id = newId();
    const ts = now();
    this.db.prepare(`INSERT INTO activity (id, exploration_id, node_id, worker, tool, action, detail, evidence_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.explorationId, input.nodeId ?? null, input.worker ?? null, input.tool ?? null,
        input.action, input.detail ?? '', input.evidenceId ?? null, ts);
    return {
      id, exploration_id: input.explorationId, node_id: input.nodeId ?? null,
      worker: input.worker ?? null, tool: input.tool ?? null, action: input.action,
      detail: input.detail ?? '', evidence_id: input.evidenceId ?? null, created_at: ts,
    };
  }

  /** Cross-worker step-level trace search, excluding the caller's own intent. */
  searchWorkerTraces(explorationId: string, query: string, excludeNodeId?: string): Activity[] {
    const like = `%${query}%`;
    const rows = this.db.prepare(`SELECT * FROM activity WHERE exploration_id = ? AND (action LIKE ? OR detail LIKE ?)
      ORDER BY created_at DESC LIMIT 100`).all(explorationId, like, like) as Array<Record<string, unknown>>;
    return rows.filter((r) => !excludeNodeId || r.node_id !== excludeNodeId).map((r) => ({
      id: r.id as string, exploration_id: r.exploration_id as string,
      node_id: (r.node_id as string) ?? null, worker: (r.worker as string) ?? null,
      tool: (r.tool as string) ?? null, action: r.action as string,
      detail: r.detail as string, evidence_id: (r.evidence_id as string) ?? null,
      created_at: r.created_at as string,
    }));
  }

  /** Coverage summary per asset: how many intents/facts/findings anchored to it. */
  coverage(explorationId: string): Array<{ asset: Asset; counts: Record<string, number>; findings: number }> {
    const rows = this.db.prepare(`SELECT a.*, n.kind FROM assets a
      LEFT JOIN exploration_anchors x ON x.asset_id = a.id AND x.exploration_id = ?
      LEFT JOIN exploration_nodes n ON n.id = x.node_id
      ORDER BY a.kind, a.value`).all(explorationId) as Array<Record<string, unknown>>;
    const map = new Map<string, { asset: Asset; counts: Record<string, number>; findings: number }>();
    for (const r of rows) {
      const asset = this.toAsset(r);
      const entry = map.get(asset.id) ?? { asset, counts: {}, findings: 0 };
      if (r.kind) {
        entry.counts[r.kind as string] = (entry.counts[r.kind as string] ?? 0) + 1;
        if (r.kind === 'finding') entry.findings += 1;
      }
      map.set(asset.id, entry);
    }
    return [...map.values()];
  }

  /** Lineage overview: goals with their spawned intents, edges and findings. */
  graphOverview(explorationId: string) {
    return {
      exploration: this.getExploration(explorationId) ?? null,
      nodes: this.listNodes(explorationId),
      edges: this.listEdges(explorationId),
      anchors: this.listAnchors(explorationId),
      assets: this.listAssets(),
      coverage: this.coverage(explorationId),
    };
  }

  private touch(explorationId: string): void {
    this.db.prepare('UPDATE explorations SET updated_at = ? WHERE id = ?').run(now(), explorationId);
  }
}
