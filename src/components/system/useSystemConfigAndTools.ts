import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.ts';
import { normalizePillTypeSettings } from '../../shared/pillSettings.ts';
import type {
  LmStudioStatus,
  PillTypeSettings,
  VisualTaggerStatus,
} from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface UseSystemConfigAndToolsParams {
  healthData: any;
  onRefreshAll: () => Promise<void>;
  onHydrateLmStudio: (status: LmStudioStatus) => void;
}

/**
 * Manages persisted workspace & ComfyUI config toggles, Visual Tagger queue controls,
 * ComfyUI connection tests, scan history, and SQLite backup/restore actions.
 */
export function useSystemConfigAndTools({
  healthData,
  onRefreshAll,
  onHydrateLmStudio,
}: UseSystemConfigAndToolsParams) {
  const [comfyuiUrl, setComfyuiUrl] = useState(
    healthData?.config?.comfyuiUrl || 'http://comfyui:8188'
  );
  const [outputDir, setOutputDir] = useState(
    healthData?.config?.comfyuiOutputDir || '/data/output'
  );
  const [modelsDir, setModelsDir] = useState(
    healthData?.config?.comfyuiModelsDir || '/data/models'
  );
  const [downloadsDir, setDownloadsDir] = useState(
    healthData?.config?.downloadsDir || '/downloads'
  );
  const [scheduledHours, setScheduledHours] = useState<number>(
    healthData?.config?.scheduledBackupHours || 0
  );
  const [quickGenBoxEnabled, setQuickGenBoxEnabled] = useState<boolean>(
    healthData?.config?.quickGenBoxEnabled !== false
  );
  const [saveUploadedPromptImages, setSaveUploadedPromptImages] = useState<boolean>(
    healthData?.config?.saveUploadedPromptImages === true
  );
  const [saveCivitaiImportImages, setSaveCivitaiImportImages] = useState<boolean>(
    healthData?.config?.saveCivitaiImportImages !== false
  );
  const [allowCivitaiShareUncharacterized, setAllowCivitaiShareUncharacterized] = useState<boolean>(
    healthData?.config?.allowCivitaiShareUncharacterized === true
  );
  const [civitaiActivityNotificationsEnabled, setCivitaiActivityNotificationsEnabled] =
    useState<boolean>(healthData?.config?.civitaiActivityNotificationsEnabled !== false);
  const [insertCouchyMetadataOnExport, setInsertCouchyMetadataOnExport] = useState<boolean>(
    healthData?.config?.insertCouchyMetadataOnExport === true
  );
  const [insertCivitaiMetadataOnExport, setInsertCivitaiMetadataOnExport] = useState<boolean>(
    healthData?.config?.insertCivitaiMetadataOnExport === true
  );
  const [galleryPillColorsEnabled, setGalleryPillColorsEnabled] = useState<boolean>(
    healthData?.config?.galleryPillColorsEnabled === true
  );
  const [pillTypeSettings, setPillTypeSettings] = useState<PillTypeSettings>(() =>
    normalizePillTypeSettings(healthData?.config?.pillTypeSettings)
  );

  // Visual Keyword Tagger (WD14 ONNX) State
  const [taggerStatus, setTaggerStatus] = useState<VisualTaggerStatus | null>(
    healthData?.visualTagger || null
  );
  const [isUpdatingTagger, setIsUpdatingTagger] = useState(false);

  const [connTestResult, setConnTestResult] = useState<any | null>(null);
  const [isTestingConn, setIsTestingConn] = useState(false);

  const [scanHistory, setScanHistory] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [integrityOk, setIntegrityOk] = useState(true);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  const flashBanner = useCallback((msg: string, durationMs = 3000) => {
    setBackupMsg(msg);
    setTimeout(() => setBackupMsg(null), durationMs);
  }, []);

  useEffect(() => {
    const cfg = healthData?.config;
    if (cfg?.quickGenBoxEnabled !== undefined) {
      setQuickGenBoxEnabled(cfg.quickGenBoxEnabled !== false);
    }
    if (cfg?.saveUploadedPromptImages !== undefined) {
      setSaveUploadedPromptImages(cfg.saveUploadedPromptImages === true);
    }
    if (cfg?.saveCivitaiImportImages !== undefined) {
      setSaveCivitaiImportImages(cfg.saveCivitaiImportImages !== false);
    }
    if (cfg?.allowCivitaiShareUncharacterized !== undefined) {
      setAllowCivitaiShareUncharacterized(cfg.allowCivitaiShareUncharacterized === true);
    }
    if (cfg?.civitaiActivityNotificationsEnabled !== undefined) {
      setCivitaiActivityNotificationsEnabled(cfg.civitaiActivityNotificationsEnabled !== false);
    }
    if (cfg?.insertCouchyMetadataOnExport !== undefined) {
      setInsertCouchyMetadataOnExport(cfg.insertCouchyMetadataOnExport === true);
    }
    if (cfg?.insertCivitaiMetadataOnExport !== undefined) {
      setInsertCivitaiMetadataOnExport(cfg.insertCivitaiMetadataOnExport === true);
    }
    if (cfg?.galleryPillColorsEnabled !== undefined) {
      setGalleryPillColorsEnabled(cfg.galleryPillColorsEnabled === true);
    }
    if (cfg?.pillTypeSettings !== undefined) {
      setPillTypeSettings(normalizePillTypeSettings(cfg.pillTypeSettings));
    }
    if (healthData?.visualTagger) {
      setTaggerStatus(healthData.visualTagger);
    }
  }, [
    healthData?.config?.quickGenBoxEnabled,
    healthData?.config?.saveUploadedPromptImages,
    healthData?.config?.saveCivitaiImportImages,
    healthData?.config?.allowCivitaiShareUncharacterized,
    healthData?.config?.civitaiActivityNotificationsEnabled,
    healthData?.config?.insertCouchyMetadataOnExport,
    healthData?.config?.insertCivitaiMetadataOnExport,
    healthData?.config?.galleryPillColorsEnabled,
    healthData?.config?.pillTypeSettings,
    healthData?.visualTagger,
  ]);

  const loadSystemDetails = useCallback(async () => {
    try {
      const [scansRes, backupsRes, lmRes, taggerRes] = await Promise.all([
        api.getScans(),
        api.getBackups(),
        api.getLmStudioStatus(),
        api.getVisualTaggerStatus(),
      ]);
      setScanHistory(scansRes.history || []);
      setBackups(backupsRes.backups || []);
      setIntegrityOk(backupsRes.integrityOk);
      setTaggerStatus(taggerRes);
      onHydrateLmStudio(lmRes);
    } catch (err: unknown) {
      console.error('Failed to load system details:', err);
    }
  }, [onHydrateLmStudio]);

  useEffect(() => {
    void loadSystemDetails();
  }, [loadSystemDetails]);

  /** Shared helper to persist a single workspace boolean preference and refresh app health. */
  const persistBooleanToggle = async (opts: {
    setter: React.Dispatch<React.SetStateAction<boolean>>;
    patch: Record<string, boolean>;
    enabled: boolean;
    enabledMsg: string;
    disabledMsg: string;
    errorLabel: string;
    durationMs?: number;
  }) => {
    opts.setter(opts.enabled);
    try {
      await api.updateConfig(opts.patch);
      flashBanner(opts.enabled ? opts.enabledMsg : opts.disabledMsg, opts.durationMs ?? 3000);
      await onRefreshAll();
    } catch (err: unknown) {
      setBackupMsg(`Failed to update ${opts.errorLabel}: ${getErrorMessage(err)}`);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.updateConfig({
      comfyuiUrl,
      comfyuiOutputDir: outputDir,
      comfyuiModelsDir: modelsDir,
      downloadsDir,
      scheduledBackupHours: scheduledHours,
      quickGenBoxEnabled,
      saveUploadedPromptImages,
      saveCivitaiImportImages,
      allowCivitaiShareUncharacterized,
      civitaiActivityNotificationsEnabled,
      insertCouchyMetadataOnExport,
      insertCivitaiMetadataOnExport,
      galleryPillColorsEnabled,
      pillTypeSettings,
    });
    flashBanner('Configuration updated successfully.');
    await onRefreshAll();
  };

  const uploadedDir = healthData?.config?.uploadedImagesDir || 'data/uploaded';

  const handleToggleQuickGenBox = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setQuickGenBoxEnabled,
      patch: { quickGenBoxEnabled: enabled },
      enabled,
      enabledMsg: 'Floating Quick Generation Box enabled.',
      disabledMsg: 'Floating Quick Generation Box disabled.',
      errorLabel: 'Quick Gen Box setting',
      durationMs: 2500,
    });

  const handleToggleSaveUploadedPromptImages = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setSaveUploadedPromptImages,
      patch: { saveUploadedPromptImages: enabled },
      enabled,
      enabledMsg: `Uploaded prompt images will be saved to ${uploadedDir}.`,
      disabledMsg: 'Uploaded prompt images will not be saved to disk.',
      errorLabel: 'uploaded prompt images setting',
    });

  const handleToggleSaveCivitaiImportImages = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setSaveCivitaiImportImages,
      patch: { saveCivitaiImportImages: enabled },
      enabled,
      enabledMsg: `Civitai URL images (1MP) will be saved to ${uploadedDir} as stack #1.`,
      disabledMsg: 'Civitai URL images will not be saved to disk.',
      errorLabel: 'Civitai import images setting',
    });

  const handleToggleAllowCivitaiShareUncharacterized = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setAllowCivitaiShareUncharacterized,
      patch: { allowCivitaiShareUncharacterized: enabled },
      enabled,
      enabledMsg: '0-character images are now eligible for Civitai draft sharing.',
      disabledMsg: '0-character images are blocked from Civitai draft sharing.',
      errorLabel: '0-character Civitai sharing setting',
    });

  const handleToggleCivitaiActivityNotifications = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setCivitaiActivityNotificationsEnabled,
      patch: { civitaiActivityNotificationsEnabled: enabled },
      enabled,
      enabledMsg: 'Civitai activity notifications enabled.',
      disabledMsg: 'Civitai activity notifications disabled.',
      errorLabel: 'Civitai activity notifications setting',
    });

  const handleToggleInsertCouchyMetadataOnExport = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setInsertCouchyMetadataOnExport,
      patch: { insertCouchyMetadataOnExport: enabled },
      enabled,
      enabledMsg: 'Couchy XMP & JSON metadata will be embedded on image download/ZIP export.',
      disabledMsg: 'Couchy export metadata disabled.',
      errorLabel: 'Couchy export metadata setting',
    });

  const handleToggleInsertCivitaiMetadataOnExport = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setInsertCivitaiMetadataOnExport,
      patch: { insertCivitaiMetadataOnExport: enabled },
      enabled,
      enabledMsg: 'Civitai/A1111 parameters metadata will be embedded on image download/ZIP export.',
      disabledMsg: 'Civitai export metadata disabled.',
      errorLabel: 'Civitai export metadata setting',
    });

  const handleToggleGalleryPillColors = (enabled: boolean) =>
    persistBooleanToggle({
      setter: setGalleryPillColorsEnabled,
      patch: { galleryPillColorsEnabled: enabled },
      enabled,
      enabledMsg: 'Main gallery model & LoRA pill colors enabled.',
      disabledMsg: 'Main gallery pill colors disabled (neutral pills).',
      errorLabel: 'gallery pill colors setting',
      durationMs: 2500,
    });

  const handleUpdatePillTypeSettings = async (next: PillTypeSettings) => {
    const normalized = normalizePillTypeSettings(next);
    setPillTypeSettings(normalized);
    try {
      await api.updateConfig({ pillTypeSettings: normalized });
      flashBanner('Updated pill colors & @mention settings.', 2500);
      await onRefreshAll();
    } catch (err: unknown) {
      setBackupMsg(`Failed to update pill settings: ${getErrorMessage(err)}`);
    }
  };

  const handleTestComfyUi = async () => {
    setIsTestingConn(true);
    setConnTestResult(null);
    try {
      const res = await api.testComfyUi(comfyuiUrl);
      setConnTestResult(res);
    } catch (err: unknown) {
      setConnTestResult({ online: false, error: getErrorMessage(err) });
    } finally {
      setIsTestingConn(false);
    }
  };

  const handleToggleVisualTagger = async (nextEnabled: boolean) => {
    setIsUpdatingTagger(true);
    try {
      const nextStatus = await api.updateVisualTaggerConfig({ enabled: nextEnabled });
      setTaggerStatus(nextStatus);
      flashBanner(
        nextEnabled
          ? 'Visual Keyword Tagging enabled. Model download (if needed) and background indexing have started.'
          : 'Visual Keyword Tagging disabled and background scan paused.',
        4000
      );
    } catch (err: unknown) {
      setBackupMsg(`Tagger error: ${getErrorMessage(err)}`);
    } finally {
      setIsUpdatingTagger(false);
    }
  };

  const handleTaggerConfigChange = async (payload: {
    threshold?: number;
    device?: 'cpu' | 'gpu';
  }) => {
    setIsUpdatingTagger(true);
    try {
      const nextStatus = await api.updateVisualTaggerConfig(payload);
      setTaggerStatus(nextStatus);
    } catch (err: unknown) {
      setBackupMsg(`Tagger config error: ${getErrorMessage(err)}`);
    } finally {
      setIsUpdatingTagger(false);
    }
  };

  const handleTaggerControl = async (
    action: 'pause' | 'resume' | 'scan_unindexed' | 'rescan_all'
  ) => {
    setIsUpdatingTagger(true);
    try {
      const nextStatus = await api.controlVisualTaggerQueue(action);
      setTaggerStatus(nextStatus);
    } catch (err: unknown) {
      setBackupMsg(`Tagger queue error: ${getErrorMessage(err)}`);
    } finally {
      setIsUpdatingTagger(false);
    }
  };

  const handleCreateBackup = async () => {
    const res = await api.createBackup('manual');
    await loadSystemDetails();
    flashBanner(`Created SQLite backup: ${res.backup.filename}`, 3500);
  };

  const finishRestore = (restoredFrom: string, safetyBackupFilename: string) => {
    setBackupMsg(
      `Restored database from ${restoredFrom}. Pre-restore safety backup saved as ${safetyBackupFilename}. Reloading…`
    );
    setTimeout(() => {
      window.location.reload();
    }, 900);
  };

  const handleRestoreSnapshot = async (filename: string) => {
    const res = await api.restoreBackupSnapshot(filename);
    finishRestore(res.result.restoredFrom, res.result.safetyBackupFilename);
  };

  const handleRestoreUpload = async (file: File) => {
    const res = await api.restoreBackupUpload(file);
    finishRestore(res.result.restoredFrom, res.result.safetyBackupFilename);
  };

  return {
    comfyuiUrl,
    setComfyuiUrl,
    outputDir,
    setOutputDir,
    modelsDir,
    setModelsDir,
    downloadsDir,
    setDownloadsDir,
    scheduledHours,
    setScheduledHours,
    quickGenBoxEnabled,
    saveUploadedPromptImages,
    saveCivitaiImportImages,
    allowCivitaiShareUncharacterized,
    civitaiActivityNotificationsEnabled,
    insertCouchyMetadataOnExport,
    insertCivitaiMetadataOnExport,
    galleryPillColorsEnabled,
    pillTypeSettings,
    taggerStatus,
    isUpdatingTagger,
    connTestResult,
    isTestingConn,
    scanHistory,
    backups,
    integrityOk,
    backupMsg,
    flashBanner,
    loadSystemDetails,
    handleSaveConfig,
    handleToggleQuickGenBox,
    handleToggleSaveUploadedPromptImages,
    handleToggleSaveCivitaiImportImages,
    handleToggleAllowCivitaiShareUncharacterized,
    handleToggleCivitaiActivityNotifications,
    handleToggleInsertCouchyMetadataOnExport,
    handleToggleInsertCivitaiMetadataOnExport,
    handleToggleGalleryPillColors,
    handleUpdatePillTypeSettings,
    handleTestComfyUi,
    handleToggleVisualTagger,
    handleTaggerConfigChange,
    handleTaggerControl,
    handleCreateBackup,
    handleRestoreSnapshot,
    handleRestoreUpload,
  };
}
