import React, { useMemo } from 'react';
import { Dices, RotateCcw } from 'lucide-react';
import type { ImageRecord, ModelInventoryItem } from '../../shared/types.ts';
import { getCleanModelLabel, normalizeLoraKey } from '../quickgen/quickGenUtils.ts';
import {
  buildEditableGenParamsFromImage,
  type InspectorEditableGenParams,
} from './useInspectorState.ts';

const SAMPLER_OPTIONS = [
  'euler',
  'euler_ancestral',
  'heun',
  'dpm_2',
  'dpm_2_ancestral',
  'lms',
  'dpm_fast',
  'dpm_adaptive',
  'dpmpp_2s_ancestral',
  'dpmpp_sde',
  'dpmpp_sde_gpu',
  'dpmpp_2m',
  'dpmpp_2m_sde',
  'dpmpp_2m_sde_gpu',
  'dpmpp_3m_sde',
  'dpmpp_3m_sde_gpu',
  'ddim',
  'uni_pc',
  'uni_pc_bh2',
  'lcm',
];

const SCHEDULER_OPTIONS = [
  'simple',
  'normal',
  'karras',
  'exponential',
  'sgm_uniform',
  'ddim_uniform',
  'beta',
  'linear_quadratic',
  'kl_optimal',
];

function areGenParamsModified(
  current: InspectorEditableGenParams,
  original: InspectorEditableGenParams
): boolean {
  return (
    current.checkpointName.trim() !== original.checkpointName.trim() ||
    current.vaeName.trim() !== original.vaeName.trim() ||
    current.seed.trim() !== original.seed.trim() ||
    current.steps.trim() !== original.steps.trim() ||
    current.cfg.trim() !== original.cfg.trim() ||
    current.sampler.trim() !== original.sampler.trim() ||
    current.scheduler.trim() !== original.scheduler.trim() ||
    current.denoise.trim() !== original.denoise.trim() ||
    current.batchSize.trim() !== original.batchSize.trim()
  );
}

interface InspectorGenParamsGridProps {
  activeImage: ImageRecord;
  editableGenParams: InspectorEditableGenParams;
  onChangeEditableGenParams: React.Dispatch<React.SetStateAction<InspectorEditableGenParams>>;
  models?: ModelInventoryItem[];
}

/**
 * Editable 2x3 Generation Parameters grid (Checkpoint, VAE, Seed, Steps/CFG,
 * Sampler/Scheduler, Denoise/Batch) with dirty indicator and one-click reset.
 */
export const InspectorGenParamsGrid: React.FC<InspectorGenParamsGridProps> = ({
  activeImage,
  editableGenParams,
  onChangeEditableGenParams,
  models = [],
}) => {
  const checkpointOptions = useMemo(() => {
    const installedVisible = models.filter(
      (m) =>
        (m.modelType === 'checkpoint' || m.modelType === 'diffusion') &&
        m.isInstalled &&
        !m.isHidden
    );
    const list: Array<{ value: string; label: string }> = installedVisible.map((m) => ({
      value: m.filename,
      label: getCleanModelLabel(m.name || m.filename),
    }));
    const current = editableGenParams.checkpointName.trim();
    if (
      current &&
      !list.some((opt) => normalizeLoraKey(opt.value) === normalizeLoraKey(current))
    ) {
      const normalizedCurrent = normalizeLoraKey(current);
      const hiddenMatch = models.find(
        (m) =>
          (m.modelType === 'checkpoint' || m.modelType === 'diffusion') &&
          m.isHidden &&
          normalizeLoraKey(m.filename) === normalizedCurrent
      );
      list.unshift({
        value: current,
        label: hiddenMatch
          ? `${getCleanModelLabel(hiddenMatch.name || hiddenMatch.filename)} (hidden)`
          : getCleanModelLabel(current),
      });
    }
    return list;
  }, [models, editableGenParams.checkpointName]);

  const samplerOptions = useMemo(() => {
    const current = editableGenParams.sampler.trim();
    return current && !SAMPLER_OPTIONS.includes(current)
      ? [current, ...SAMPLER_OPTIONS]
      : SAMPLER_OPTIONS;
  }, [editableGenParams.sampler]);

  const schedulerOptions = useMemo(() => {
    const current = editableGenParams.scheduler.trim();
    return current && !SCHEDULER_OPTIONS.includes(current)
      ? [current, ...SCHEDULER_OPTIONS]
      : SCHEDULER_OPTIONS;
  }, [editableGenParams.scheduler]);

  const originalGenParams = useMemo(
    () => buildEditableGenParamsFromImage(activeImage),
    [activeImage]
  );

  const isGenParamsModified = useMemo(
    () => areGenParamsModified(editableGenParams, originalGenParams),
    [editableGenParams, originalGenParams]
  );

  // Match active checkpoint option value even if stored without path or with different casing
  const selectedCheckpointValue = useMemo(() => {
    const current = editableGenParams.checkpointName.trim();
    if (!current) return '';
    const match = checkpointOptions.find(
      (opt) => normalizeLoraKey(opt.value) === normalizeLoraKey(current)
    );
    return match ? match.value : current;
  }, [editableGenParams.checkpointName, checkpointOptions]);

  const handleResetGenParams = () => {
    const base = buildEditableGenParamsFromImage(activeImage);
    onChangeEditableGenParams((prev) => ({
      ...base,
      aspectRatio: prev.aspectRatio,
    }));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="font-display font-semibold text-zinc-200 uppercase tracking-wider">
            Generation Parameters
          </h4>
          {isGenParamsModified && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-medium">
              Edited
            </span>
          )}
        </div>
        {isGenParamsModified && (
          <button
            type="button"
            onClick={handleResetGenParams}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-200 text-[11px] cursor-pointer transition-colors"
            title="Reset Generation Parameters to original image metadata"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono tabular-nums">
        {/* 1. Checkpoint (Pull-down) */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <label
            htmlFor="inspector-param-checkpoint"
            className="block text-[10px] font-sans text-zinc-400"
          >
            Checkpoint
          </label>
          <select
            id="inspector-param-checkpoint"
            value={selectedCheckpointValue}
            onChange={(e) =>
              onChangeEditableGenParams((prev) => ({
                ...prev,
                checkpointName: e.target.value,
              }))
            }
            title={editableGenParams.checkpointName || 'Select Checkpoint'}
            className="w-full bg-transparent text-zinc-100 truncate focus:outline-none cursor-pointer"
          >
            {checkpointOptions.length === 0 && <option value="">—</option>}
            {checkpointOptions.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-zinc-900 text-zinc-100">
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* 2. VAE */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <label
            htmlFor="inspector-param-vae"
            className="block text-[10px] font-sans text-zinc-400"
          >
            VAE
          </label>
          <input
            id="inspector-param-vae"
            type="text"
            value={editableGenParams.vaeName}
            onChange={(e) =>
              onChangeEditableGenParams((prev) => ({
                ...prev,
                vaeName: e.target.value,
              }))
            }
            placeholder="Baked / Default"
            title={editableGenParams.vaeName || 'Baked / Default'}
            className="w-full bg-transparent text-zinc-100 placeholder:text-zinc-500 truncate focus:outline-none"
          />
        </div>

        {/* 3. Seed */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <div className="flex items-center justify-between gap-1">
            <label
              htmlFor="inspector-param-seed"
              className="block text-[10px] font-sans text-zinc-400"
            >
              Seed
            </label>
            <button
              type="button"
              onClick={() =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  seed: String(Math.floor(Math.random() * 1e15) + 1),
                }))
              }
              className="text-zinc-400 hover:text-indigo-300 transition-colors cursor-pointer"
              title="Randomize seed for Run Workflow"
              aria-label="Randomize seed"
            >
              <Dices className="w-3.5 h-3.5" />
            </button>
          </div>
          <input
            id="inspector-param-seed"
            type="text"
            inputMode="numeric"
            value={editableGenParams.seed}
            onChange={(e) =>
              onChangeEditableGenParams((prev) => ({
                ...prev,
                seed: e.target.value.replace(/[^\d]/g, ''),
              }))
            }
            placeholder="Random"
            title={editableGenParams.seed || 'Random seed'}
            className="w-full bg-transparent text-zinc-100 placeholder:text-zinc-500 truncate focus:outline-none"
          />
        </div>

        {/* 4. Steps / CFG */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <span className="block text-[10px] font-sans text-zinc-400">Steps / CFG</span>
          <div className="flex items-center gap-1 text-zinc-100">
            <input
              type="text"
              inputMode="numeric"
              aria-label="Steps"
              value={editableGenParams.steps}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  steps: e.target.value.replace(/[^\d]/g, ''),
                }))
              }
              placeholder="—"
              className="w-9 bg-transparent text-zinc-100 focus:outline-none"
            />
            <span className="text-zinc-500">/</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="CFG"
              value={editableGenParams.cfg}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  cfg: e.target.value.replace(/[^\d.]/g, ''),
                }))
              }
              placeholder="—"
              className="w-12 bg-transparent text-zinc-100 focus:outline-none"
            />
          </div>
        </div>

        {/* 5. Sampler / Scheduler (Pull-downs) */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <span className="block text-[10px] font-sans text-zinc-400">Sampler / Scheduler</span>
          <div className="flex items-center gap-1 text-zinc-100 min-w-0">
            <select
              aria-label="Sampler"
              value={editableGenParams.sampler}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  sampler: e.target.value,
                }))
              }
              title={`Sampler: ${editableGenParams.sampler || '—'}`}
              className="min-w-0 flex-1 bg-transparent text-zinc-100 truncate focus:outline-none cursor-pointer"
            >
              {!editableGenParams.sampler && <option value="">—</option>}
              {samplerOptions.map((s) => (
                <option key={s} value={s} className="bg-zinc-900 text-zinc-100">
                  {s}
                </option>
              ))}
            </select>
            <span className="text-zinc-500 shrink-0">·</span>
            <select
              aria-label="Scheduler"
              value={editableGenParams.scheduler}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  scheduler: e.target.value,
                }))
              }
              title={`Scheduler: ${editableGenParams.scheduler || '—'}`}
              className="min-w-0 flex-1 bg-transparent text-zinc-100 truncate focus:outline-none cursor-pointer"
            >
              {!editableGenParams.scheduler && <option value="">—</option>}
              {schedulerOptions.map((sch) => (
                <option key={sch} value={sch} className="bg-zinc-900 text-zinc-100">
                  {sch}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 6. Denoise / Batch */}
        <div className="bg-zinc-950 border border-zinc-800 focus-within:border-indigo-500 rounded-lg p-2.5 transition-colors">
          <span className="block text-[10px] font-sans text-zinc-400">Denoise / Batch</span>
          <div className="flex items-center gap-1 text-zinc-100">
            <input
              type="text"
              inputMode="decimal"
              aria-label="Denoise"
              value={editableGenParams.denoise}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  denoise: e.target.value.replace(/[^\d.]/g, ''),
                }))
              }
              placeholder="1"
              className="w-10 bg-transparent text-zinc-100 focus:outline-none"
            />
            <span className="text-zinc-500">·</span>
            <span className="text-zinc-400 text-[11px]">Batch</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Batch Size"
              value={editableGenParams.batchSize}
              onChange={(e) =>
                onChangeEditableGenParams((prev) => ({
                  ...prev,
                  batchSize: e.target.value.replace(/[^\d]/g, ''),
                }))
              }
              placeholder="1"
              className="w-7 bg-transparent text-zinc-100 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {activeImage.missingFields.length > 0 && (
        <p className="text-[11px] text-zinc-500">
          Unextracted fields: {activeImage.missingFields.join(' · ')}
        </p>
      )}
    </div>
  );
};
