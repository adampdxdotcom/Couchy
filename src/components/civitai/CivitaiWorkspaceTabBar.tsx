import React from 'react';
import {
  BarChart3,
  Bot,
  CalendarDays,
  FileText,
  Flag,
  LayoutGrid,
  Lightbulb,
  TrendingUp,
  Upload,
  Zap,
} from 'lucide-react';

export type CivitaiWorkspaceSubTab =
  | 'upload'
  | 'schedule'
  | 'stats'
  | 'growth'
  | 'buzz'
  | 'insights'
  | 'campaigns'
  | 'advisor'
  | 'articles'
  | 'showcase';

interface WorkspaceTabItem {
  id: CivitaiWorkspaceSubTab;
  label: string;
  Icon: React.FC<{ className?: string }>;
}

const WORKSPACE_AND_OPS_TABS: WorkspaceTabItem[] = [
  { id: 'upload', label: 'Model Upload', Icon: Upload },
  { id: 'articles', label: 'Articles', Icon: FileText },
  { id: 'showcase', label: 'Showcase', Icon: LayoutGrid },
  { id: 'buzz', label: 'Buzz', Icon: Zap },
  { id: 'schedule', label: 'Schedule', Icon: CalendarDays },
];

const ANALYTICS_TABS: WorkspaceTabItem[] = [
  { id: 'growth', label: 'Growth', Icon: TrendingUp },
  { id: 'stats', label: 'Model Stats', Icon: BarChart3 },
  { id: 'insights', label: 'Insights', Icon: Lightbulb },
  { id: 'campaigns', label: 'Campaigns', Icon: Flag },
  { id: 'advisor', label: 'Advisor', Icon: Bot },
];

const ALL_TAB_IDS = new Set<string>([
  ...WORKSPACE_AND_OPS_TABS.map((t) => t.id),
  ...ANALYTICS_TABS.map((t) => t.id),
]);

export function isCivitaiWorkspaceSubTab(value: string | null): value is CivitaiWorkspaceSubTab {
  return value !== null && ALL_TAB_IDS.has(value);
}

interface CivitaiWorkspaceTabBarProps {
  activeTab: CivitaiWorkspaceSubTab;
  onSelectTab: (tab: CivitaiWorkspaceSubTab) => void;
}

/**
 * Centered sub-tab bar for the Civitai workspace with a subtle divider
 * separating publishing/operations tabs from analytics tabs.
 */
export const CivitaiWorkspaceTabBar: React.FC<CivitaiWorkspaceTabBarProps> = ({
  activeTab,
  onSelectTab,
}) => {
  const renderTabButton = ({ id, label, Icon }: WorkspaceTabItem) => {
    const isActive = activeTab === id;
    return (
      <button
        key={id}
        role="tab"
        type="button"
        aria-selected={isActive}
        onClick={() => onSelectTab(id)}
        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          isActive
            ? 'bg-indigo-600 text-white'
            : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70'
        }`}
      >
        <Icon className="w-3.5 h-3.5 shrink-0" />
        <span>{label}</span>
      </button>
    );
  };

  return (
    <div className="shrink-0 flex justify-center pb-4 lg:pt-4 lg:pb-3.5">
      <div
        role="tablist"
        aria-label="Civitai workspace sections"
        className="inline-flex max-w-full overflow-x-auto items-center gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800"
      >
        {WORKSPACE_AND_OPS_TABS.map(renderTabButton)}
        <span
          aria-hidden="true"
          className="w-px h-5 bg-zinc-800 mx-1 shrink-0"
        />
        {ANALYTICS_TABS.map(renderTabButton)}
      </div>
    </div>
  );
};
