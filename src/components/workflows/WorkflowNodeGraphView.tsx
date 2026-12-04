import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Maximize2, Minus, Plus } from 'lucide-react';
import {
  computeWorkflowGraphLayout,
  type PositionedGraphNode,
} from './workflowGraphLayout.ts';

export interface WorkflowNodeGraphViewProps {
  graph: Record<string, any>;
  onJumpToNodeSettings?: (searchQuery: string) => void;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 1.4;

/**
 * Read-only interactive visual flow diagram of the active ComfyUI API workflow.
 * Highlights COUCHY:* hook nodes and lets users click any node to trace connections
 * or jump straight to its editable settings card.
 */
export const WorkflowNodeGraphView: React.FC<WorkflowNodeGraphViewProps> = ({
  graph,
  onJumpToNodeSettings,
}) => {
  const layout = useMemo(() => computeWorkflowGraphLayout(graph), [graph]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(0.85);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panOriginRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(
    null
  );

  // Fit graph width nicely into viewport on initial load or graph change
  const handleFitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el || layout.width <= 0) return;
    const availW = Math.max(320, el.clientWidth - 24);
    const availH = Math.max(320, el.clientHeight - 24);
    const fitScale = Math.min(availW / layout.width, availH / layout.height, 1.0);
    setZoom(Math.max(MIN_ZOOM, Math.min(1.0, Number(fitScale.toFixed(2)))));
    el.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  }, [layout.width, layout.height]);

  useEffect(() => {
    handleFitToView();
    setSelectedNodeId(null);
  }, [handleFitToView]);

  const selectedNode: PositionedGraphNode | null = useMemo(
    () => layout.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [layout.nodes, selectedNodeId]
  );

  // Connected neighbor set for subtle focus highlighting when a node is clicked
  const connectedNodeIds = useMemo(() => {
    if (!selectedNodeId) return null;
    const set = new Set<string>([selectedNodeId]);
    for (const edge of layout.edges) {
      if (edge.fromNodeId === selectedNodeId) set.add(edge.toNodeId);
      if (edge.toNodeId === selectedNodeId) set.add(edge.fromNodeId);
    }
    return set;
  }, [layout.edges, selectedNodeId]);

  const handleMouseDownCanvas = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-graph-node="true"]')) return;
    const el = viewportRef.current;
    if (!el) return;
    setSelectedNodeId(null);
    setIsPanning(true);
    panOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  };

  const handleMouseMoveCanvas = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panOriginRef.current || !viewportRef.current) return;
    const dx = e.clientX - panOriginRef.current.x;
    const dy = e.clientY - panOriginRef.current.y;
    viewportRef.current.scrollLeft = panOriginRef.current.scrollLeft - dx;
    viewportRef.current.scrollTop = panOriginRef.current.scrollTop - dy;
  };

  const endPanning = () => {
    setIsPanning(false);
    panOriginRef.current = null;
  };

  if (layout.nodes.length === 0) {
    return (
      <p className="text-xs text-zinc-500 italic p-6 text-center">
        No graph nodes available to visualize.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {/* Compact Legend & Zoom Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-indigo-300 font-mono">
            <span className="w-2 h-2 rounded-full bg-indigo-400 shrink-0" />
            <span>COUCHY:* Hook ({layout.hookCount})</span>
          </span>
          <span className="text-zinc-700">&middot;</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-zinc-500 shrink-0" />
            <span>Internal Node ({layout.nodes.length - layout.hookCount})</span>
          </span>
          <span className="text-zinc-700">&middot;</span>
          <span className="font-mono text-zinc-500">
            {layout.edges.length} links · Read-only
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - 0.1).toFixed(2))))}
            className="p-1.5 bg-zinc-950 border border-zinc-800 hover:bg-zinc-800 rounded-md text-zinc-300 cursor-pointer"
            title="Zoom out"
          >
            <Minus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1.0)}
            className="px-2 py-1 bg-zinc-950 border border-zinc-800 hover:bg-zinc-800 rounded-md font-mono tabular-nums text-[11px] text-zinc-300 cursor-pointer min-w-[46px]"
            title="Reset zoom to 100%"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.1).toFixed(2))))}
            className="p-1.5 bg-zinc-950 border border-zinc-800 hover:bg-zinc-800 rounded-md text-zinc-300 cursor-pointer"
            title="Zoom in"
          >
            <Plus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={handleFitToView}
            className="inline-flex items-center gap-1 px-2 py-1 bg-zinc-950 border border-zinc-800 hover:bg-zinc-800 rounded-md text-[11px] text-zinc-300 cursor-pointer ml-1"
            title="Fit entire workflow in view"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* Scrollable / Drag-to-Pan Read-Only Canvas */}
      <div
        ref={viewportRef}
        onMouseDown={handleMouseDownCanvas}
        onMouseMove={handleMouseMoveCanvas}
        onMouseUp={endPanning}
        onMouseLeave={endPanning}
        className={`relative h-[560px] w-full overflow-auto rounded-xl border border-zinc-800/90 bg-zinc-950 select-none ${
          isPanning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        {/* Scaled outer box so native scrollbars match the zoomed canvas size */}
        <div
          style={{
            width: `${Math.ceil(layout.width * zoom)}px`,
            height: `${Math.ceil(layout.height * zoom)}px`,
          }}
          className="relative"
        >
          <div
            style={{
              width: `${layout.width}px`,
              height: `${layout.height}px`,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
            }}
            className="relative"
          >
            {/* Subtle background grid & Bézier wire layer */}
            <svg
              width={layout.width}
              height={layout.height}
              className="absolute inset-0 pointer-events-none"
            >
              <defs>
                <pattern
                  id="couchy-graph-dots"
                  width="24"
                  height="24"
                  patternUnits="userSpaceOnUse"
                >
                  <circle cx="1" cy="1" r="1" fill="#27272a" />
                </pattern>
              </defs>
              <rect width={layout.width} height={layout.height} fill="url(#couchy-graph-dots)" />

              {layout.edges.map((edge) => {
                const isHighlighted =
                  !selectedNodeId ||
                  edge.fromNodeId === selectedNodeId ||
                  edge.toNodeId === selectedNodeId;
                const dx = Math.max(36, Math.abs(edge.toX - edge.fromX) * 0.48);
                const pathD = `M ${edge.fromX} ${edge.fromY} C ${edge.fromX + dx} ${edge.fromY}, ${
                  edge.toX - dx
                } ${edge.toY}, ${edge.toX} ${edge.toY}`;
                return (
                  <g key={edge.id} opacity={isHighlighted ? 0.9 : 0.16}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={edge.color}
                      strokeWidth={selectedNodeId && isHighlighted ? 2.4 : 1.6}
                      strokeLinecap="round"
                    />
                    <circle cx={edge.fromX} cy={edge.fromY} r="3" fill={edge.color} />
                    <circle cx={edge.toX} cy={edge.toY} r="3" fill={edge.color} />
                  </g>
                );
              })}
            </svg>

            {/* Read-only Node Cards */}
            {layout.nodes.map((node) => {
              const isSelected = node.id === selectedNodeId;
              const isDimmed = Boolean(connectedNodeIds && !connectedNodeIds.has(node.id));
              return (
                <button
                  key={node.id}
                  type="button"
                  data-graph-node="true"
                  onClick={() =>
                    setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
                  }
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                  className={`absolute text-left rounded-xl border transition-opacity cursor-pointer flex flex-col justify-between overflow-hidden ${
                    isSelected
                      ? 'bg-zinc-900 border-indigo-400 ring-2 ring-indigo-500/40 z-20'
                      : node.isCouchyHook
                        ? 'bg-zinc-900/95 border-indigo-500/50 hover:border-indigo-400 z-10'
                        : 'bg-zinc-900/80 border-zinc-800 hover:border-zinc-600 z-10'
                  } ${isDimmed ? 'opacity-30' : 'opacity-100'}`}
                >
                  {/* Header */}
                  <div
                    className={`px-2.5 h-9 flex items-center justify-between gap-2 border-b ${
                      node.isCouchyHook
                        ? 'bg-indigo-950/45 border-indigo-500/30'
                        : 'bg-zinc-950/60 border-zinc-800/80'
                    }`}
                  >
                    <span
                      className={`truncate ${
                        node.isCouchyHook
                          ? 'font-mono text-[11px] font-semibold text-indigo-300'
                          : 'font-display text-[11px] font-semibold text-zinc-100'
                      }`}
                      title={node.title}
                    >
                      {node.title}
                    </span>
                  </div>

                  {/* Linked Inputs & Key Scalar Preview */}
                  <div className="px-2.5 py-1.5 space-y-0.5 flex-1 overflow-hidden">
                    {node.linkedInputs.map((inp) => (
                      <div
                        key={inp.key}
                        className="flex items-center justify-between gap-1 text-[10px] font-mono text-zinc-400 leading-[18px]"
                      >
                        <span className="truncate">{inp.key}</span>
                        <span className="text-zinc-600 shrink-0">&larr; #{inp.sourceNodeId}</span>
                      </div>
                    ))}
                    {node.scalarPreviews.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 text-[10px] font-mono leading-[17px]"
                      >
                        <span className="text-zinc-500 shrink-0">{item.key}</span>
                        <span className="text-zinc-200 truncate" title={item.value}>
                          {item.value}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Footer Metadata */}
                  <div className="px-2.5 h-6 flex items-center justify-between gap-1.5 bg-zinc-950/70 border-t border-zinc-800/70 text-[10px] font-mono text-zinc-500">
                    <span className="truncate" title={node.classType}>
                      {node.classType}
                    </span>
                    <span className="shrink-0 text-zinc-600">#{node.id}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Selected Node Summary Bar */}
      {selectedNode ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={
                  selectedNode.isCouchyHook
                    ? 'font-mono font-semibold text-indigo-300'
                    : 'font-display font-semibold text-zinc-100'
                }
              >
                {selectedNode.title}
              </span>
              <span className="font-mono text-[11px] text-zinc-500">
                {selectedNode.classType} &middot; #{selectedNode.id}
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">
              {selectedNode.linkedInputs.length} incoming wire
              {selectedNode.linkedInputs.length === 1 ? '' : 's'} &middot;{' '}
              {layout.edges.filter((e) => e.fromNodeId === selectedNode.id).length} outgoing wire
              {layout.edges.filter((e) => e.fromNodeId === selectedNode.id).length === 1 ? '' : 's'}
            </p>
          </div>

          {onJumpToNodeSettings && (
            <button
              type="button"
              onClick={() => onJumpToNodeSettings(selectedNode.title)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium rounded-lg cursor-pointer shrink-0"
            >
              <span>Edit in Node Settings</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-zinc-500">
          Click any node to trace its upstream and downstream wires, or drag the canvas to pan.
        </p>
      )}
    </div>
  );
};
