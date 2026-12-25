import React, { Suspense, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  Database,
  Loader2,
  Network,
  RefreshCw,
  Server,
  Share2,
  ShieldCheck,
  Sparkles,
  Tags,
} from 'lucide-react';
import type {
  AppToastMessage,
  ImageRecord,
  LoraExplorerItem,
  ModelInventoryItem,
  WorkflowLibraryItem,
} from '../shared/types.ts';
import type { AuthUser, GenerationReadinessResponse } from '../shared/apiTypes.ts';
import { WorkspacePreferencesSection } from './system/WorkspacePreferencesSection.tsx';
import { QuickGenAndPillsSection } from './system/QuickGenAndPillsSection.tsx';
import { VisualTaggerSection } from './system/VisualTaggerSection.tsx';
import { LmStudioTemplatesSection } from './system/LmStudioTemplatesSection.tsx';
import { ComfyUiConnectionSection } from './system/ComfyUiConnectionSection.tsx';
import { GenerationReadinessCard } from './system/GenerationReadinessCard.tsx';
import { ModelCleanupSection } from './system/ModelCleanupSection.tsx';
import { DatabaseBackupSection } from './system/DatabaseBackupSection.tsx';
import { CollectionsAndScannerSection } from './system/CollectionsAndScannerSection.tsx';
import { StatsSection } from './system/StatsSection.tsx';
import { CivitaiSettingsSection } from './system/CivitaiSettingsSection.tsx';
import { AccountSecuritySection } from './system/AccountSecuritySection.tsx';
import { useLmStudioSettings } from './system/useLmStudioSettings.ts';
import { useSystemConfigAndTools } from './system/useSystemConfigAndTools.ts';
import { lazyNamed } from '../utils/lazyWithRetry.ts';

const SystemHelpSection = lazyNamed(
  () => import('./system/SystemHelpSection.tsx'),
  'SystemHelpSection'
);
const WorkflowLibraryView = lazyNamed(
  () => import('./WorkflowLibraryView.tsx'),
  'WorkflowLibraryView'
);

const SubTabLoadingFallback: React.FC = () => (
  <div className="flex items-center justify-center py-12 text-zinc-400 text-xs gap-2">
    <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
    <span>Loading section…</span>
  </div>
);

export type SystemSubTab =
  | 'tagger'
  | 'quick_gen'
  | 'stats'
  | 'lm_studio'
  | 'comfyui'
  | 'workflow'
  | 'civitai'
  | 'backup'
  | 'scanner'
  | 'account'
  | 'help';

const SYSTEM_SUB_TABS: {
  id: SystemSubTab;
  label: string;
  icon: React.FC<{ className?: string }>;
  requiresCivitaiKey?: boolean;
  requiresAuth?: boolean;
}[] = [
  { id: 'tagger', label: 'Search', icon: Tags },
  { id: 'quick_gen', label: 'Quick Gen & Pills', icon: Sparkles },
  { id: 'stats', label: 'Stats', icon: BarChart3 },
  { id: 'lm_studio', label: 'Agent', icon: Bot },
  { id: 'comfyui', label: 'ComfyUI', icon: Server },
  { id: 'workflow', label: 'Workflow', icon: Network },
  { id: 'civitai', label: 'Civitai', icon: Share2, requiresCivitaiKey: true },
  { id: 'backup', label: 'Database', icon: Database },
  { id: 'scanner', label: 'Metadata', icon: RefreshCw },
  { id: 'account', label: 'Account', icon: ShieldCheck, requiresAuth: true },
  { id: 'help', label: 'Help', icon: BookOpen },
];

interface SystemAndBackupViewProps {
  healthData: any;
  onRefreshAll: () => Promise<void>;
  initialSubTab?: SystemSubTab;
  onReadinessUpdated?: (readiness: GenerationReadinessResponse) => void;
  workflows: WorkflowLibraryItem[];
  refreshVersion?: number;
  models: ModelInventoryItem[];
  loras: LoraExplorerItem[];
  checkpoints: string[];
  onOpenImage: (img: ImageRecord) => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  authUser?: AuthUser | null;
  envAdminManaged?: boolean;
  onLogout?: () => Promise<void>;
}

/**
 * System Workspace: organizes Workspace Preferences, Visual Tagger, LM Studio Templates,
 * ComfyUI Connection, Database Backups, and Filesystem Scanner into focused sub-tabs.
 */
export const SystemAndBackupView: React.FC<SystemAndBackupViewProps> = ({
  healthData,
  onRefreshAll,
  initialSubTab = 'tagger',
  onReadinessUpdated,
  workflows,
  refreshVersion = 0,
  models,
  loras,
  checkpoints,
  onOpenImage,
  onPushToast,
  authUser = null,
  envAdminManaged = false,
  onLogout,
}) => {
  const hasCivitaiKey = Boolean(healthData?.config?.hasCivitaiKey);
  const [activeSubTab, setActiveSubTab] = useState<SystemSubTab>(initialSubTab);

  useEffect(() => {
    setActiveSubTab(initialSubTab);
  }, [initialSubTab]);

  // Gracefully fall back if a conditional sub-tab becomes unavailable
  useEffect(() => {
    if ((!hasCivitaiKey && activeSubTab === 'civitai') || (!authUser && activeSubTab === 'account')) {
      setActiveSubTab('tagger');
    }
  }, [hasCivitaiKey, authUser, activeSubTab]);

  const lm = useLmStudioSettings();
  const sys = useSystemConfigAndTools({
    healthData,
    onRefreshAll,
    onHydrateLmStudio: lm.hydrateFromStatus,
  });

  const visibleSubTabs = SYSTEM_SUB_TABS.filter(
    (tab) => (!tab.requiresCivitaiKey || hasCivitaiKey) && (!tab.requiresAuth || Boolean(authUser))
  );

  return (
    <div className="px-6 py-6 max-w-7xl mx-auto space-y-5 text-xs">
      {sys.backupMsg && (
        <div className="p-3.5 bg-indigo-500/15 border border-indigo-500/40 rounded-xl text-indigo-200">
          {sys.backupMsg}
        </div>
      )}

      {/* Compact Global Workspace UI Toggles */}
      <WorkspacePreferencesSection
        saveUploadedPromptImages={sys.saveUploadedPromptImages}
        saveCivitaiImportImages={sys.saveCivitaiImportImages}
        allowCivitaiShareUncharacterized={sys.allowCivitaiShareUncharacterized}
        civitaiActivityNotificationsEnabled={sys.civitaiActivityNotificationsEnabled}
        insertCouchyMetadataOnExport={sys.insertCouchyMetadataOnExport}
        insertCivitaiMetadataOnExport={sys.insertCivitaiMetadataOnExport}
        uploadedImagesDir={healthData?.config?.uploadedImagesDir}
        hideCivitaiToggles={hasCivitaiKey}
        onToggleSaveUploadedPromptImages={sys.handleToggleSaveUploadedPromptImages}
        onToggleSaveCivitaiImportImages={sys.handleToggleSaveCivitaiImportImages}
        onToggleAllowCivitaiShareUncharacterized={sys.handleToggleAllowCivitaiShareUncharacterized}
        onToggleCivitaiActivityNotifications={sys.handleToggleCivitaiActivityNotifications}
        onToggleInsertCouchyMetadataOnExport={sys.handleToggleInsertCouchyMetadataOnExport}
        onToggleInsertCivitaiMetadataOnExport={sys.handleToggleInsertCivitaiMetadataOnExport}
      />

      {/* System Sub-Tab Navigation */}
      <div
        role="tablist"
        aria-label="System settings sections"
        className="bg-zinc-900/90 border border-zinc-800 rounded-xl p-1.5 flex flex-wrap gap-1.5"
      >
        {visibleSubTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveSubTab(tab.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Sub-Tab Panel */}
      {activeSubTab === 'tagger' && (
        <VisualTaggerSection
          taggerStatus={sys.taggerStatus}
          isUpdatingTagger={sys.isUpdatingTagger}
          onToggleVisualTagger={sys.handleToggleVisualTagger}
          onTaggerConfigChange={sys.handleTaggerConfigChange}
          onTaggerControl={sys.handleTaggerControl}
        />
      )}

      {activeSubTab === 'quick_gen' && (
        <QuickGenAndPillsSection
          quickGenBoxEnabled={sys.quickGenBoxEnabled}
          galleryPillColorsEnabled={sys.galleryPillColorsEnabled}
          pillTypeSettings={sys.pillTypeSettings}
          onToggleQuickGenBox={sys.handleToggleQuickGenBox}
          onToggleGalleryPillColors={sys.handleToggleGalleryPillColors}
          onUpdatePillTypeSettings={sys.handleUpdatePillTypeSettings}
        />
      )}

      {activeSubTab === 'lm_studio' && (
        <LmStudioTemplatesSection
          lmStatus={lm.lmStatus}
          lmBaseUrl={lm.lmBaseUrl}
          setLmBaseUrl={lm.setLmBaseUrl}
          lmSelectedModel={lm.lmSelectedModel}
          setLmSelectedModel={lm.setLmSelectedModel}
          lmFollowLoadedModel={lm.lmFollowLoadedModel}
          onToggleFollowLoadedModel={lm.handleToggleFollowLoadedModel}
          isTestingLm={lm.isTestingLm}
          onTestLmStudio={lm.handleTestLmStudio}
          conversationSystemPrompt={lm.conversationSystemPrompt}
          setConversationSystemPrompt={lm.setConversationSystemPrompt}
          onSaveConversationPrompt={lm.handleSaveConversationPrompt}
          onResetConversationPrompt={lm.handleResetConversationPrompt}
          batchExpansionPrompt={lm.batchExpansionPrompt}
          setBatchExpansionPrompt={lm.setBatchExpansionPrompt}
          onSaveBatchExpansionPrompt={lm.handleSaveBatchExpansionPrompt}
          onResetBatchExpansionPrompt={lm.handleResetBatchExpansionPrompt}
          guidingFeedback={lm.guidingFeedback}
        />
      )}

      {activeSubTab === 'comfyui' && (
        <div className="space-y-5">
          <GenerationReadinessCard
            onRefreshAll={onRefreshAll}
            onReadinessUpdated={onReadinessUpdated}
          />
          <ComfyUiConnectionSection
            comfyuiUrl={sys.comfyuiUrl}
            setComfyuiUrl={sys.setComfyuiUrl}
            outputDir={sys.outputDir}
            setOutputDir={sys.setOutputDir}
            modelsDir={sys.modelsDir}
            setModelsDir={sys.setModelsDir}
            downloadsDir={sys.downloadsDir}
            setDownloadsDir={sys.setDownloadsDir}
            scheduledHours={sys.scheduledHours}
            setScheduledHours={sys.setScheduledHours}
            connTestResult={sys.connTestResult}
            isTestingConn={sys.isTestingConn}
            onTestComfyUi={sys.handleTestComfyUi}
            onSaveConfig={sys.handleSaveConfig}
          />
          <ModelCleanupSection
            initialStatus={healthData?.modelCleanup || null}
            onRefreshAll={onRefreshAll}
            onFeedback={(msg) => sys.flashBanner(msg, 4000)}
          />
        </div>
      )}

      {activeSubTab === 'workflow' && (
        <Suspense fallback={<SubTabLoadingFallback />}>
          <WorkflowLibraryView
            embedded
            workflows={workflows}
            refreshVersion={refreshVersion}
            models={models}
            loras={loras}
            checkpoints={checkpoints}
            onRefresh={onRefreshAll}
            onOpenImage={onOpenImage}
            onPushToast={onPushToast}
          />
        </Suspense>
      )}

      {activeSubTab === 'civitai' && hasCivitaiKey && (
        <CivitaiSettingsSection
          saveCivitaiImportImages={sys.saveCivitaiImportImages}
          allowCivitaiShareUncharacterized={sys.allowCivitaiShareUncharacterized}
          civitaiActivityNotificationsEnabled={sys.civitaiActivityNotificationsEnabled}
          insertCivitaiMetadataOnExport={sys.insertCivitaiMetadataOnExport}
          uploadedImagesDir={healthData?.config?.uploadedImagesDir}
          onToggleSaveCivitaiImportImages={sys.handleToggleSaveCivitaiImportImages}
          onToggleAllowCivitaiShareUncharacterized={sys.handleToggleAllowCivitaiShareUncharacterized}
          onToggleCivitaiActivityNotifications={sys.handleToggleCivitaiActivityNotifications}
          onToggleInsertCivitaiMetadataOnExport={sys.handleToggleInsertCivitaiMetadataOnExport}
        />
      )}

      {activeSubTab === 'backup' && (
        <DatabaseBackupSection
          integrityOk={sys.integrityOk}
          backups={sys.backups}
          onCreateBackup={sys.handleCreateBackup}
          onRestoreSnapshot={sys.handleRestoreSnapshot}
          onRestoreUpload={sys.handleRestoreUpload}
        />
      )}

      {activeSubTab === 'scanner' && (
        <CollectionsAndScannerSection
          scanHistory={sys.scanHistory}
          onRefreshAll={onRefreshAll}
          onReloadSystemDetails={sys.loadSystemDetails}
        />
      )}

      {activeSubTab === 'stats' && <StatsSection />}

      {activeSubTab === 'account' && authUser && onLogout && (
        <AccountSecuritySection
          authUser={authUser}
          envAdminManaged={envAdminManaged}
          onLogout={onLogout}
          onPushToast={onPushToast}
        />
      )}

      {activeSubTab === 'help' && (
        <Suspense fallback={<SubTabLoadingFallback />}>
          <SystemHelpSection lmStatus={lm.lmStatus} />
        </Suspense>
      )}
    </div>
  );
};
