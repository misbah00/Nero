import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { GraphStore, assetDedupKey } from './graph-store.js';

describe('GraphStore dual-graph', () => {
  let store: GraphStore;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nero-graph-'));
    store = new GraphStore(path.join(dir, 'graph.sqlite'));
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('builds a deterministic asset hierarchy with dedup across tasks', () => {
    const company = store.upsertCompany('example.com');
    const root = store.addAsset({ company: company.name, kind: 'root_domain', value: 'example.com' });
    const sub = store.addAsset({ company: company.name, kind: 'subdomain', value: 'api.example.com', parentId: root.asset.id });
    const ep = store.addAsset({ company: company.name, kind: 'endpoint', value: 'api.example.com/api/users', parentId: sub.asset.id, scope: 'in' });
    expect(root.created).toBe(true);
    expect(store.addAsset({ company: company.name, kind: 'root_domain', value: 'EXAMPLE.COM' }).created).toBe(false);
    expect(ep.asset.parent_id).toBe(sub.asset.id);
    expect(store.listAssets({ company: 'example.com', kind: 'endpoint' })).toHaveLength(1);
    expect(assetDedupKey(null, 'root_domain', 'example.com', null)).toMatch(/^[a-f0-9]{24}$/);
    expect(() => store.addAsset({ kind: 'ip', value: '1.2.3.4', parentId: ep.asset.id })).toThrow(/invalid hierarchy/);
  });

  it('links goal → intent → fact → finding with edges, anchors and coverage', () => {
    const root = store.addAsset({ company: 'acme.test', kind: 'root_domain', value: 'acme.test' }).asset;
    const ep = store.addAsset({ company: 'acme.test', kind: 'endpoint', value: 'acme.test/api', parentId: root.id }).asset;
    const ex = store.createExploration({ target: 'acme.test', company: 'acme.test' });

    const goal = store.addNode({ explorationId: ex.id, kind: 'goal', title: 'Temukan celah API' });
    const intent = store.addNode({ explorationId: ex.id, kind: 'intent', title: 'Uji CORS /api', status: 'done', assetIds: [ep.id] });
    const fact = store.addNode({ explorationId: ex.id, kind: 'fact', title: 'ACAO *', body: 'dua origin + OPTIONS', status: 'done', assetIds: [ep.id] });
    const finding = store.addNode({
      explorationId: ex.id, kind: 'finding', title: 'Wildcard CORS', severity: 'LOW', verdict: 'positif',
      evidenceIds: ['ev_1', 'ev_2'], status: 'done', assetIds: [ep.id],
    });

    store.addEdge(ex.id, goal.id, intent.id, 'spawns');
    store.addEdge(ex.id, intent.id, fact.id, 'yields');
    store.addEdge(ex.id, fact.id, finding.id, 'proves');
    store.addEdge(ex.id, goal.id, intent.id, 'spawns'); // idempotent
    store.addAnchor(ex.id, finding.id, ep.id); // idempotent

    const overview = store.graphOverview(ex.id);
    expect(overview.edges).toHaveLength(3);
    expect(overview.anchors).toHaveLength(3);
    expect(store.assetsForNode(intent.id).map((a) => a.id)).toEqual([ep.id]);
    expect(store.nodesForAsset(ep.id).map((n) => n.kind).sort()).toEqual(['fact', 'finding', 'intent']);

    const cov = overview.coverage.find((c) => c.asset.id === ep.id)!;
    expect(cov.findings).toBe(1);
    expect(cov.counts.intent).toBe(1);
    const untouched = overview.coverage.find((c) => c.asset.id === root.id)!;
    expect(untouched.findings).toBe(0);
  });

  it('keeps cross-worker trace activity searchable while excluding own intent', () => {
    const ex = store.createExploration({ target: 'acme.test' });
    const i1 = store.addNode({ explorationId: ex.id, kind: 'intent', title: 'worker A' });
    const i2 = store.addNode({ explorationId: ex.id, kind: 'intent', title: 'worker B' });
    store.addActivity({ explorationId: ex.id, nodeId: i1.id, worker: 'A', tool: 'bash', action: 'hidden param', detail: 'found token_field', evidenceId: 'ev_a' });
    store.addActivity({ explorationId: ex.id, nodeId: i2.id, worker: 'B', tool: 'bash', action: 'probe', detail: 'nothing' });

    expect(store.searchWorkerTraces(ex.id, 'token_field')).toHaveLength(1);
    expect(store.searchWorkerTraces(ex.id, 'token_field', i1.id)).toHaveLength(0);
    expect(store.searchWorkerTraces(ex.id, 'probe', i2.id)).toHaveLength(0);
  });

  it('persists across store instances with foreign keys intact', () => {
    const ex = store.createExploration({ target: 'persist.test' });
    const asset = store.addAsset({ kind: 'ip', value: '10.0.0.1' }).asset;
    const node = store.addNode({ explorationId: ex.id, kind: 'hint', title: 'open port', assetIds: [asset.id] });
    store.close();
    store = new GraphStore(path.join(dir, 'graph.sqlite'));
    expect(store.listExplorations()).toHaveLength(1);
    expect(store.getNode(node.id)?.title).toBe('open port');
    expect(store.assetsForNode(node.id)[0]?.value).toBe('10.0.0.1');
  });
});
