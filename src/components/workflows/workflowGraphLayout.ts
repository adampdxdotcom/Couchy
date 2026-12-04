/**
 * Pure topological layout helper for rendering a read-only visual node graph
 * from a ComfyUI API workflow JSON object.
 */

export interface GraphLinkedInput {
  key: string;
  sourceNodeId: string;
  sourceSlot: number;
}

export interface GraphScalarPreview {
  key: string;
  value: string;
}

export interface PositionedGraphNode {
  id: string;
  title: string;
  classType: string;
  isCouchyHook: boolean;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  linkedInputs: GraphLinkedInput[];
  scalarPreviews: GraphScalarPreview[];
  outputSlots: number[];
}

export interface PositionedGraphEdge {
  id: string;
  fromNodeId: string;
  fromSlot: number;
  toNodeId: string;
  toInputKey: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: string;
}

export interface ComputedWorkflowGraphLayout {
  nodes: PositionedGraphNode[];
  edges: PositionedGraphEdge[];
  width: number;
  height: number;
  hookCount: number;
}

const NODE_WIDTH = 246;
const COL_GAP = 76;
const ROW_GAP = 22;
const PADDING = 28;
const HEADER_HEIGHT = 36;
const INPUT_ROW_HEIGHT = 18;
const SCALAR_ROW_HEIGHT = 17;
const FOOTER_HEIGHT = 24;

/** Maps ComfyUI input names to subtle domain wire colors for quick visual tracing. */
export function getWireColorForInput(inputKey: string): string {
  const k = inputKey.toLowerCase();
  if (k.includes('model') || k.includes('unet')) return '#818cf8'; // indigo
  if (k.includes('clip') || k.includes('text') || k.includes('prompt') || k.includes('string')) {
    return '#38bdf8'; // sky
  }
  if (k.includes('vae')) return '#fb7185'; // rose
  if (k.includes('latent') || k.includes('samples')) return '#c084fc'; // purple
  if (k.includes('image') || k.includes('pixels')) return '#34d399'; // emerald
  if (k.includes('switch') || k.includes('on_true') || k.includes('on_false') || k.includes('bool')) {
    return '#fbbf24'; // amber
  }
  if (k.includes('positive') || k.includes('negative') || k.includes('conditioning')) {
    return '#f97316'; // orange
  }
  return '#71717a'; // zinc-500
}

/** Summarizes up to 3 scalar parameters on a node for compact card readability. */
function extractScalarPreviews(nodeObj: Record<string, any>): GraphScalarPreview[] {
  const inputs = nodeObj.inputs && typeof nodeObj.inputs === 'object' ? nodeObj.inputs : {};
  const classType = String(nodeObj.class_type || '');
  const previews: GraphScalarPreview[] = [];

  if (
    classType.toLowerCase().includes('power lora loader') ||
    Boolean(inputs.PowerLoraLoaderHeaderWidget)
  ) {
    const loraEntries = Object.entries(inputs).filter(
      ([k, v]) => /^lora_\d+$/i.test(k) && v && typeof v === 'object' && (v as any).lora
    );
    const active = loraEntries.filter(([, v]) => Boolean((v as any).on));
    previews.push({
      key: 'loras',
      value: active.length > 0 ? `${active.length} active` : 'none active',
    });
    return previews;
  }

  for (const [key, val] of Object.entries(inputs)) {
    if (Array.isArray(val) || (val !== null && typeof val === 'object')) continue;
    if (key === 'PowerLoraLoaderHeaderWidget' || key === '➕ Add Lora') continue;
    const raw = val === '' ? '(empty)' : String(val);
    const trimmed = raw.replace(/\s+/g, ' ').trim();
    const display = trimmed.length > 26 ? `${trimmed.slice(0, 25)}…` : trimmed;
    previews.push({ key, value: display });
    if (previews.length >= 3) break;
  }

  return previews;
}

/**
 * Computes a deterministic left-to-right DAG layout for a ComfyUI API prompt graph.
 */
export function computeWorkflowGraphLayout(
  graph: Record<string, any> | null | undefined
): ComputedWorkflowGraphLayout {
  if (!graph || typeof graph !== 'object') {
    return { nodes: [], edges: [], width: 640, height: 320, hookCount: 0 };
  }

  const nodeIds = Object.keys(graph).filter(
    (id) => graph[id] && typeof graph[id] === 'object'
  );
  if (nodeIds.length === 0) {
    return { nodes: [], edges: [], width: 640, height: 320, hookCount: 0 };
  }

  const nodeIdSet = new Set(nodeIds);
  const parentsMap = new Map<string, Set<string>>();
  const childrenMap = new Map<string, Set<string>>();
  const linkedInputsMap = new Map<string, GraphLinkedInput[]>();
  const outputSlotsMap = new Map<string, Set<number>>();

  for (const id of nodeIds) {
    parentsMap.set(id, new Set());
    childrenMap.set(id, new Set());
    linkedInputsMap.set(id, []);
    outputSlotsMap.set(id, new Set());
  }

  // Extract directed links from ComfyUI [sourceNodeId, outputSlot] tuples
  for (const id of nodeIds) {
    const inputs = graph[id].inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const [fieldKey, val] of Object.entries(inputs)) {
      if (Array.isArray(val) && val.length >= 2) {
        const srcId = String(val[0]);
        const srcSlot = Number(val[1]) || 0;
        if (nodeIdSet.has(srcId) && srcId !== id) {
          parentsMap.get(id)!.add(srcId);
          childrenMap.get(srcId)!.add(id);
          linkedInputsMap.get(id)!.push({
            key: fieldKey,
            sourceNodeId: srcId,
            sourceSlot: srcSlot,
          });
          outputSlotsMap.get(srcId)!.add(srcSlot);
        }
      }
    }
  }

  // 1. Longest-path topological column assignment (cycle-safe)
  const colMap = new Map<string, number>();
  const visiting = new Set<string>();
  const computeCol = (id: string): number => {
    if (colMap.has(id)) return colMap.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxParentCol = -1;
    for (const parentId of parentsMap.get(id) || []) {
      maxParentCol = Math.max(maxParentCol, computeCol(parentId));
    }
    visiting.delete(id);
    const col = maxParentCol + 1;
    colMap.set(id, col);
    return col;
  };
  for (const id of nodeIds) {
    computeCol(id);
  }

  // 2. Pull zero-indegree source nodes closer to their first consumer to shorten long wires
  for (const id of nodeIds) {
    if ((parentsMap.get(id)?.size || 0) === 0) {
      const children = Array.from(childrenMap.get(id) || []);
      if (children.length > 0) {
        const minChildCol = Math.min(...children.map((c) => colMap.get(c) ?? 1));
        colMap.set(id, Math.max(0, minChildCol - 1));
      }
    }
  }

  // Group nodes by column
  const maxCol = Math.max(0, ...Array.from(colMap.values()));
  const columns: string[][] = Array.from({ length: maxCol + 1 }, () => []);
  for (const id of nodeIds) {
    columns[colMap.get(id) ?? 0].push(id);
  }

  // 3. Order nodes within each column by parent barycenter to reduce edge crossings
  const orderIndex = new Map<string, number>();
  for (let col = 0; col <= maxCol; col++) {
    columns[col].sort((a, b) => {
      const parentsA = Array.from(parentsMap.get(a) || []);
      const parentsB = Array.from(parentsMap.get(b) || []);
      const avgA =
        parentsA.length > 0
          ? parentsA.reduce((acc, p) => acc + (orderIndex.get(p) ?? 0), 0) / parentsA.length
          : Number.MAX_SAFE_INTEGER;
      const avgB =
        parentsB.length > 0
          ? parentsB.reduce((acc, p) => acc + (orderIndex.get(p) ?? 0), 0) / parentsB.length
          : Number.MAX_SAFE_INTEGER;
      if (avgA !== avgB) return avgA - avgB;
      const titleA = String(graph[a]._meta?.title || graph[a].class_type || a);
      const titleB = String(graph[b]._meta?.title || graph[b].class_type || b);
      return titleA.localeCompare(titleB);
    });
    columns[col].forEach((id, idx) => orderIndex.set(id, idx));
  }

  // 4. Compute node boxes and vertical positions per column
  const positionedNodes: PositionedGraphNode[] = [];
  const nodeById = new Map<string, PositionedGraphNode>();
  let maxColumnBottom = 0;

  for (let col = 0; col <= maxCol; col++) {
    let cursorY = PADDING;
    const x = PADDING + col * (NODE_WIDTH + COL_GAP);

    for (const id of columns[col]) {
      const raw = graph[id];
      const title = String(raw._meta?.title || raw.class_type || `Node ${id}`);
      const classType = String(raw.class_type || 'UnknownNode');
      const isCouchyHook = /^COUCHY:[A-Z0-9_]+/i.test(title.trim());
      const linkedInputs = linkedInputsMap.get(id) || [];
      const scalarPreviews = extractScalarPreviews(raw);
      const outputSlots = Array.from(outputSlotsMap.get(id) || []).sort((a, b) => a - b);

      const bodyRowsHeight =
        (linkedInputs.length > 0 ? linkedInputs.length * INPUT_ROW_HEIGHT + 6 : 0) +
        (scalarPreviews.length > 0 ? scalarPreviews.length * SCALAR_ROW_HEIGHT + 6 : 0);
      const height = Math.max(76, HEADER_HEIGHT + Math.max(12, bodyRowsHeight) + FOOTER_HEIGHT);

      const node: PositionedGraphNode = {
        id,
        title,
        classType,
        isCouchyHook,
        col,
        x,
        y: cursorY,
        width: NODE_WIDTH,
        height,
        linkedInputs,
        scalarPreviews,
        outputSlots,
      };
      positionedNodes.push(node);
      nodeById.set(id, node);
      cursorY += height + ROW_GAP;
    }

    maxColumnBottom = Math.max(maxColumnBottom, cursorY - ROW_GAP + PADDING);
  }

  // 5. Compute exact Bézier edge port coordinates
  const edges: PositionedGraphEdge[] = [];
  for (const target of positionedNodes) {
    target.linkedInputs.forEach((inp, idx) => {
      const source = nodeById.get(inp.sourceNodeId);
      if (!source) return;
      const outIdx = Math.max(0, source.outputSlots.indexOf(inp.sourceSlot));
      const outCount = Math.max(1, source.outputSlots.length);
      const fromX = source.x + source.width;
      const fromY =
        source.y +
        HEADER_HEIGHT +
        ((outIdx + 0.5) / outCount) * Math.max(20, source.height - HEADER_HEIGHT - FOOTER_HEIGHT);

      const toX = target.x;
      const toY = target.y + HEADER_HEIGHT + 6 + idx * INPUT_ROW_HEIGHT + INPUT_ROW_HEIGHT / 2;

      edges.push({
        id: `${source.id}:${inp.sourceSlot}->${target.id}:${inp.key}`,
        fromNodeId: source.id,
        fromSlot: inp.sourceSlot,
        toNodeId: target.id,
        toInputKey: inp.key,
        fromX,
        fromY,
        toX,
        toY,
        color: getWireColorForInput(inp.key),
      });
    });
  }

  const width = Math.max(
    640,
    PADDING * 2 + (maxCol + 1) * NODE_WIDTH + maxCol * COL_GAP
  );
  const height = Math.max(360, maxColumnBottom);
  const hookCount = positionedNodes.filter((n) => n.isCouchyHook).length;

  return { nodes: positionedNodes, edges, width, height, hookCount };
}
