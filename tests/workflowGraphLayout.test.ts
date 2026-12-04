import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { resolveServerWorkflowPath } from '../src/server/workflows/workflowPaths.ts';
import { computeWorkflowGraphLayout } from '../src/components/workflows/workflowGraphLayout.ts';

describe('workflowGraphLayout', () => {
  it('lays out primary_workflow.json without overlapping nodes and highlights COUCHY:* hooks', () => {
    const primaryGraph = JSON.parse(
      fs.readFileSync(resolveServerWorkflowPath('primary_workflow.json'), 'utf-8')
    ) as Record<string, any>;

    const layout = computeWorkflowGraphLayout(primaryGraph);
    assert.equal(layout.nodes.length, Object.keys(primaryGraph).length);
    assert.ok(layout.hookCount >= 10, 'should identify COUCHY:* hook nodes');
    assert.ok(layout.edges.length > 0, 'should extract directed node links');
    assert.ok(layout.width > 640 && layout.height > 360);

    // Ensure no two nodes in the same column overlap vertically
    const byCol = new Map<number, typeof layout.nodes>();
    for (const node of layout.nodes) {
      const list = byCol.get(node.col) || [];
      list.push(node);
      byCol.set(node.col, list);
    }
    for (const colNodes of byCol.values()) {
      colNodes.sort((a, b) => a.y - b.y);
      for (let i = 1; i < colNodes.length; i++) {
        assert.ok(
          colNodes[i].y >= colNodes[i - 1].y + colNodes[i - 1].height,
          `nodes ${colNodes[i - 1].id} and ${colNodes[i].id} should not overlap`
        );
      }
    }

    // Ensure terminal COUCHY:SAVE_IMAGE sits to the right of upstream sampler
    const sampler = layout.nodes.find((n) => n.title === 'COUCHY:SAMPLER');
    const saveImg = layout.nodes.find((n) => n.title === 'COUCHY:SAVE_IMAGE');
    assert.ok(sampler && saveImg);
    assert.ok(saveImg.col > sampler.col, 'Save Image should be downstream of Sampler');
  });

  it('handles empty or cyclic graphs safely without throwing', () => {
    const empty = computeWorkflowGraphLayout({});
    assert.equal(empty.nodes.length, 0);
    assert.equal(empty.edges.length, 0);

    const cyclic = computeWorkflowGraphLayout({
      a: { class_type: 'NodeA', inputs: { prev: ['b', 0] } },
      b: { class_type: 'NodeB', inputs: { prev: ['a', 0] } },
    });
    assert.equal(cyclic.nodes.length, 2);
    assert.equal(cyclic.edges.length, 2);
  });
});
