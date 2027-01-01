import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { isReaderOnly } from '../lib/shell';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  EyeOff,
  AlertCircle,
  Shield,
  Sliders,
  Cpu,
  Cloud,
  CheckCircle2,
  Check,
  Volume2,
  Trash2,
  Zap,
  HardDrive,
  ArrowRight,
  ReadAloud,
  RotateCw,
  Type,
  Lens,
  History,
  Feather,
  Monitor,
  ArrowLeft,
} from '@/components/ui/icons';
import {
  useModelMemory,
  useSettings,
  TestConnectionResult,
  type ModelMemoryStatus,
  type Settings,
  type UnloadAfter,
  type UpdateSettingsPayload,
} from '../hooks/useSettings';
import { toast } from '../store/useToastStore';
import { AppearanceSection } from '../components/settings/AppearanceSection';
import { AccessibilitySection } from '../components/settings/AccessibilitySection';
import { ModelFolderSection } from '../components/settings/ModelFolderSection';
import { SharingSection } from '../components/settings/SharingSection';
import { useLayoutStore } from '../store/useLayoutStore';
import { DESKTOP_ONLY_SECTIONS, SettingRow, SettingsSection } from '../components/settings/SettingsSection';
import { SettingsNav, type SettingsNavItem } from '../components/settings/SettingsNav';
import { ONBOARDING_DONE_KEYS } from '../components/start/StartPage';
import { useSoundEffects, playUiSound } from '../hooks/useSoundEffects';
import { Badge, Button, Card, Chip, IconButton, Input, Segmented, Select, Switch } from '../components/ui';
import {
  getUiSoundSettings,
  setUiSoundEnabled,
  setUiSoundVolume,
  setUiThemeSwitchSoundEnabled,
  subscribeUiSoundSettings,
  type UiSoundSettings,
} from '../audio/soundPlayer';
import { TTS_SPEEDS, formatSpeed } from '../components/reader/AudioPlayerBar';

const OPENROUTER_MODEL_PRESETS = [
  { label: 'DeepSeek V4 Flash', model: 'deepseek/deepseek-v4-flash' },
  { label: 'Claude Sonnet 5.5', model: 'anthropic/claude-sonnet-5.5' },
  { label: 'Llama 3.3 70B', model: 'meta-llama/llama-3.3-70b-instruct' },
];

const TTS_VOICE_OPTIONS = [
  { id: 'af_heart', name: 'Heart (American Female)' },
  { id: 'am_adam', name: 'Adam (American Male)' },
  { id: 'bf_alice', name: 'Alice (British Female)' },
  { id: 'bm_george', name: 'George (British Male)' },
];


/**
 * What a reload costs on this computer, measured by the sidecar (median of the
 * last 10 loads per model). UI standard §14: show the effect of a setting from
 * this machine's own history, and say so plainly when there is none yet.
 */
function ModelReloadNote({ status }: { status?: ModelMemoryStatus }) {
  if (!status || status.sidecar !== 'up') {
    return <>Reload times appear here once the helper process is running.</>;
  }
  const parts: string[] = [];
  const embed = status.models.embed?.typicalLoadSeconds;
  const reranker = status.models.reranker?.typicalLoadSeconds;
  if (typeof embed === 'number') parts.push(`about ${Math.round(embed)} s for the search model`);
  if (typeof reranker === 'number') parts.push(`about ${Math.round(reranker)} s for the source-checking model`);
  if (parts.length === 0) {
    return <>No reloads measured on this computer yet; the times appear after the first import or search.</>;
  }
  return <>On this computer, reloading takes {parts.join(' and ')}, going by recent loads.</>;
}

/** The language-model fields, which are saved together as one connection. */
interface Connection {
  provider: 'openrouter' | 'local';
  openrouterApiKey: string;
  openrouterModel: string;
  localPreset: 'ollama' | 'lmstudio' | 'custom';
  localBaseUrl: string;
  localModel: string;
  localApiKey: string;
}

function connectionFrom(settings: Settings): Connection {
  const rawPreset = (settings.local?.preset || 'ollama').toLowerCase();
  return {
    provider: settings.aiProvider === 'local' || settings.aiProvider === 'ollama' ? 'local' : 'openrouter',
    openrouterApiKey: settings.openrouter?.apiKey || '',
    openrouterModel: settings.openrouter?.model || 'deepseek/deepseek-v4-flash',
    localPreset: rawPreset === 'lmstudio' || rawPreset === 'custom' ? rawPreset : 'ollama',
    localBaseUrl: settings.local?.baseUrl || 'http://127.0.0.1:11434/v1',
    localModel: settings.local?.model || 'llama3',
    localApiKey: settings.local?.apiKey || '',
  };
}

/** Wide windows show the category list beside the open category (the lg breakpoint, 1024 px). */
const WIDE_QUERY = '(min-width: 1024px)';
function useWideWindow(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

/**
 * Settings, one category per page (`/settings/<category>`). A wide window shows the category list
 * beside the open category; a narrow one shows the list at `/settings` and each category on its
 * own page. Every setting applies as soon as it changes, except the language model, whose fields
 * only make sense together: they are saved as one connection with Save connection.
 */
/** Choices for Settings → Language model → Wait for an answer (local models; the backend clamps to 30 s-30 min). */
const LOCAL_WAIT_DEFAULT_MS = 180_000;
const LOCAL_WAIT_CHOICES_MS = [60_000, 120_000, 180_000, 300_000, 600_000, 1_800_000];

/** The listed choices, plus a stored value that is not one of them (set through .env), so it still shows. */
function localWaitChoices(current: number): number[] {
  return LOCAL_WAIT_CHOICES_MS.includes(current)
    ? LOCAL_WAIT_CHOICES_MS
    : [...LOCAL_WAIT_CHOICES_MS, current].sort((a, b) => a - b);
}

function formatWait(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} seconds`;
  const min = s / 60;
  const text = Number.isInteger(min) ? String(min) : min.toFixed(1);
  return `${text} ${min === 1 ? 'minute' : 'minutes'}`;
}

export const SettingsRoute: React.FC = () => {
  const {
    settings,
    isLoading,
    isError,
    error,
    updateSettings,
    resetSettings,
    testConnection,
    clearTtsCache,
  } = useSettings();

  // Form state
  const [provider, setProvider] = useState<'openrouter' | 'local'>('openrouter');
  const [openrouterApiKey, setOpenrouterApiKey] = useState('');
  const [openrouterModel, setOpenrouterModel] = useState('deepseek/deepseek-v4-flash');
  const [showOpenrouterKey, setShowOpenrouterKey] = useState(false);

  const [localPreset, setLocalPreset] = useState<'ollama' | 'lmstudio' | 'custom'>('ollama');
  const [localBaseUrl, setLocalBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [localModel, setLocalModel] = useState('llama3');
  const [localApiKey, setLocalApiKey] = useState('');
  const [showLocalKey, setShowLocalKey] = useState(false);

  const [importSize, setImportSize] = useState<number>(50);
  const [parallelBookSynthesis, setParallelBookSynthesis] = useState<boolean>(false);
  const [pdfTableDetection, setPdfTableDetection] = useState<boolean>(true);
  const [matchSentences, setMatchSentences] = useState<boolean>(true);
  const [pdfMathExtraction, setPdfMathExtraction] = useState<boolean>(false);
  const [placeQuotesNearSource, setPlaceQuotesNearSource] = useState<boolean>(true);
  const [unloadAfter, setUnloadAfter] = useState<UnloadAfter>('auto');
  const [localTimeoutMs, setLocalTimeoutMs] = useState<number>(LOCAL_WAIT_DEFAULT_MS);
  const modelMemory = useModelMemory();

  // TTS Form state
  const readOnClick = useLayoutStore((st) => st.readOnClick);
  const setReadOnClick = useLayoutStore((st) => st.setReadOnClick);
  const [ttsEnabled, setTtsEnabled] = useState<boolean>(true);
  const [ttsDefaultVoice, setTtsDefaultVoice] = useState<string>('af_heart');
  const [ttsDefaultSpeed, setTtsDefaultSpeed] = useState<number>(1.0);
  const [ttsAutoScroll, setTtsAutoScroll] = useState<boolean>(true);
  const [ttsCacheMaxMB, setTtsCacheMaxMB] = useState<number>(500);
  const [ttsKeepLoaded, setTtsKeepLoaded] = useState<boolean>(false);
  const [showClearCacheConfirm, setShowClearCacheConfirm] = useState<boolean>(false);

  // Diagnostic & Feedback state
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { playClick, playSuccess } = useSoundEffects();

  // Settings apply as soon as they change. "Saved" shows (and is announced) in the page header.
  const queryClient = useQueryClient();
  const [savedNote, setSavedNote] = useState('');
  const savedTimer = useRef<number | undefined>(undefined);
  const applySetting = useCallback(
    async (patch: UpdateSettingsPayload) => {
      try {
        await updateSettings.mutateAsync(patch);
        setSavedNote('Saved');
        window.clearTimeout(savedTimer.current);
        savedTimer.current = window.setTimeout(() => setSavedNote(''), 2500);
      } catch (err: any) {
        toast.error(err.message || 'Could not save that setting');
        // Puts the control back to the stored value.
        queryClient.invalidateQueries({ queryKey: ['settings'] });
      }
    },
    [updateSettings, queryClient],
  );
  // Sliders report every step; save once the hand stops.
  const pendingApply = useRef<Record<string, number>>({});
  const applySoon = (key: string, patch: UpdateSettingsPayload) => {
    window.clearTimeout(pendingApply.current[key]);
    pendingApply.current[key] = window.setTimeout(() => void applySetting(patch), 500);
  };

  // The connection draft is kept while it differs from what is stored, so a refetch after another
  // setting applies never wipes half-typed connection details.
  const savedConnection = useMemo(() => (settings ? connectionFrom(settings) : null), [settings]);
  const draftConnection: Connection = {
    provider,
    openrouterApiKey,
    openrouterModel,
    localPreset,
    localBaseUrl,
    localModel,
    localApiKey,
  };
  const connectionDirty =
    savedConnection !== null && JSON.stringify(draftConnection) !== JSON.stringify(savedConnection);
  const connectionDirtyRef = useRef(false);
  connectionDirtyRef.current = connectionDirty;
  /** Set after saving or resetting: the next stored values replace the draft, even a masked key. */
  const takeStoredConnection = useRef(true);

  // UI Sound Effects state (persisted in localStorage via soundPlayer)
  const [soundSettings, setSoundSettings] = useState<UiSoundSettings>(() => getUiSoundSettings());

  useEffect(() => {
    return subscribeUiSoundSettings((updated) => {
      setSoundSettings(updated);
    });
  }, []);

  const handleToggleSoundEnabled = (checked: boolean) => {
    setUiSoundEnabled(checked);
    if (checked) {
      playUiSound('ui.toggle.on');
    }
  };

  const handleSoundVolumeChange = (vol: number) => {
    setUiSoundVolume(vol);
  };

  const handleToggleThemeSwitchSound = (checked: boolean) => {
    setUiThemeSwitchSoundEnabled(checked);
    playUiSound(checked ? 'ui.toggle.on' : 'ui.toggle.off');
  };

  const handlePreviewThemeSignature = () => {
    playUiSound('settings.theme.preview');
  };

  const isOnboardingQuery = searchParams.get('onboarding') === 'true';
  const openrouterKey = settings?.openrouterApiKey || settings?.openrouter?.apiKey || '';
  const localBase = settings?.localBaseUrl || '';
  const hasSkipped = typeof window !== 'undefined' && (
    localStorage.getItem('dunnelens.onboarding.dismissed') === 'true' ||
    localStorage.getItem('dunnelens_onboarding_skipped') === 'true' ||
    sessionStorage.getItem('dunnelens_onboarding_skipped') === 'true'
  );
  const isOnboarding = isOnboardingQuery || (!openrouterKey.trim() && !localBase.trim() && !hasSkipped);

  const handleSkipOnboarding = () => {
    playClick();
    if (typeof window !== 'undefined') {
      localStorage.setItem('dunnelens.onboarding.dismissed', 'true');
      localStorage.setItem('dunnelens_onboarding_skipped', 'true');
      sessionStorage.setItem('dunnelens_onboarding_skipped', 'true');
    }
    navigate('/');
  };

  // Populate form when settings are loaded or reset
  useEffect(() => {
    if (settings) {
      if (takeStoredConnection.current || !connectionDirtyRef.current) {
        takeStoredConnection.current = false;
        const c = connectionFrom(settings);
        setProvider(c.provider);
        setOpenrouterApiKey(c.openrouterApiKey);
        setOpenrouterModel(c.openrouterModel);
        setLocalPreset(c.localPreset);
        setLocalBaseUrl(c.localBaseUrl);
        setLocalModel(c.localModel);
        setLocalApiKey(c.localApiKey);
      }

      if (typeof settings.importMaxSizeMB === 'number') {
        setImportSize(settings.importMaxSizeMB);
      }

      setParallelBookSynthesis(Boolean(settings.parallelBookSynthesis));
      setPdfTableDetection(settings.pdfTableDetection !== false);
      setPdfMathExtraction(settings.pdfMathExtraction === true);
      setPlaceQuotesNearSource(settings.placeQuotesNearSource !== false);
      setMatchSentences(settings.matchSentencesInBackground !== false);
      setUnloadAfter(settings.models?.unloadAfter ?? 'auto');
      setLocalTimeoutMs(settings.local?.timeoutMs || LOCAL_WAIT_DEFAULT_MS);

      if (settings.tts) {
        setTtsEnabled(settings.tts.enabled ?? true);
        setTtsDefaultVoice(settings.tts.defaultVoice || 'af_heart');
        setTtsDefaultSpeed(settings.tts.defaultSpeed ?? 1.0);
        setTtsAutoScroll(settings.tts.autoScroll ?? true);
        setTtsCacheMaxMB(settings.tts.cacheMaxMB ?? 500);
        setTtsKeepLoaded(Boolean(settings.tts.keepLoaded));
      }
    }
  }, [settings]);

  const handleApplyLocalPreset = (preset: 'ollama' | 'lmstudio' | 'custom') => {
    setLocalPreset(preset);
    setTestResult(null);
    if (preset === 'ollama') {
      setLocalBaseUrl('http://127.0.0.1:11434/v1');
      setLocalModel('llama3');
    } else if (preset === 'lmstudio') {
      setLocalBaseUrl('http://127.0.0.1:1234/v1');
      setLocalModel('');
    }
  };

  const handleTestConnection = async () => {
    playClick();
    setTestResult(null);
    try {
      const payload =
        provider === 'openrouter'
          ? {
              provider: 'openrouter',
              apiKey: openrouterApiKey,
              model: openrouterModel,
              baseUrl: 'https://openrouter.ai/api/v1',
            }
          : {
              provider: 'local',
              baseUrl: localBaseUrl,
              apiKey: localApiKey,
              model: localModel,
            };

      const result = await testConnection.mutateAsync(payload);
      setTestResult(result);
      if (result.success) {
        playSuccess();
        toast.success(`Connection succeeded (${result.latencyMs}ms)`);
      } else {
        toast.warning(result.message || 'Connection test returned a warning');
      }
    } catch (err: any) {
      const message = err.message || 'Connection test failed';
      setTestResult({
        success: false,
        latencyMs: 0,
        message,
      });
      toast.error(message);
    }
  };

  const handleSaveConnection = async () => {
    playClick();
    try {
      await updateSettings.mutateAsync({
        aiProvider: provider,
        openrouter: {
          apiKey: openrouterApiKey,
          model: openrouterModel,
        },
        local: {
          preset: localPreset,
          baseUrl: localBaseUrl,
          model: localModel,
          apiKey: localApiKey,
        },
      });
      takeStoredConnection.current = true;
      playSuccess();
      toast.success('Connection saved');
      if (typeof window !== 'undefined') {
        localStorage.setItem('dunnelens.onboarding.dismissed', 'true');
        localStorage.setItem('dunnelens_onboarding_skipped', 'true');
        sessionStorage.setItem('dunnelens_onboarding_skipped', 'true');
      }
    } catch (err: any) {
      toast.error(err.message || 'Could not save the connection');
    }
  };

  const handleClearCache = async () => {
    setShowClearCacheConfirm(false);
    playClick();
    try {
      const res = await clearTtsCache.mutateAsync();
      const freedMB = (res.freedBytes / (1024 * 1024)).toFixed(1);
      playSuccess();
      toast.success(`Audio cache cleared (${freedMB} MB freed)`);
    } catch (err: any) {
      toast.error(err.message || 'Could not clear the audio cache');
    }
  };

  const handleResetConfirm = async () => {
    setShowResetConfirm(false);
    setTestResult(null);
    playClick();
    try {
      takeStoredConnection.current = true;
      await resetSettings.mutateAsync();
      setUiSoundEnabled(true);
      setUiSoundVolume(24);
      setUiThemeSwitchSoundEnabled(true);
      setReadOnClick(true);
      playSuccess();
      toast.success('Settings reset to their defaults');
    } catch (err: any) {
      toast.error(err.message || 'Could not reset settings');
    }
  };

  // Run setup again: forget that onboarding was finished, then reload so App shows the start page.
  const handleRunSetupAgain = () => {
    playClick();
    try {
      for (const k of ONBOARDING_DONE_KEYS) localStorage.removeItem(k);
      sessionStorage.removeItem('dunnelens_onboarding_skipped');
    } catch {
      // Storage blocked: nothing to clear, and the start page cannot be remembered either way.
    }
    window.location.assign('/');
  };

  const location = useLocation();
  const { section } = useParams<{ section?: string }>();
  const wide = useWideWindow();

  // Moving between categories puts focus on the new category's heading and the page at its top,
  // so keyboard and screen-reader users land where the list sent them. Not on the first load.
  const firstSection = useRef(true);
  useEffect(() => {
    if (!section || isLoading) return;
    if (firstSection.current) {
      firstSection.current = false;
      return;
    }
    window.scrollTo({ top: 0 });
    document.getElementById(`${section}-heading`)?.focus({ preventScroll: true });
  }, [section, isLoading]);

  const sections = useMemo<SettingsNavItem[]>(
    () => [
      { id: 'appearance', label: 'Appearance', icon: Type, meta: 'Look, contrast, text size, motion' },
      { id: 'language-model', label: 'Language model', icon: Cpu, meta: 'The model that writes Lens Readings' },
      { id: 'imports', label: 'Imports', icon: Sliders, meta: 'File size, tables and formulas in PDFs' },
      { id: 'editing', label: 'Editing', icon: Feather, meta: 'Where copied text goes' },
      { id: 'performance', label: 'Performance', icon: Zap, meta: 'Parallel work and memory' },
      { id: 'sharing', label: 'Sharing computers', icon: Monitor, meta: 'Turns with other programs' },
      { id: 'models', label: 'Models', icon: HardDrive, meta: 'Where the models are kept' },
      { id: 'read-aloud', label: 'Read aloud', icon: ReadAloud, meta: isReaderOnly() ? 'What a tap on the text does' : 'Voice, speed and audio cache' },
      { id: 'sounds', label: 'Sounds', icon: Volume2, meta: 'Interface sounds and volume' },
      { id: 'accessibility', label: 'Accessibility', icon: Eye, meta: 'Guarantees, limits and keys' },
      { id: 'privacy', label: 'Privacy', icon: Shield, meta: 'What stays on this computer' },
      { id: 'setup', label: 'Setup and reset', icon: History, meta: 'Run setup again, reset settings' },
    ].filter((sec) => !(isReaderOnly() && DESKTOP_ONLY_SECTIONS.includes(sec.id))),
    [],
  );
  const sectionIds = sections.map((sec) => sec.id);

  // Old links (`/settings#accessibility`) and the start-up check (`/settings?onboarding=true`)
  // land on the matching category; a wide window opens the first category rather than a bare list.
  if (!section) {
    const hashId = location.hash.replace(/^#/, '');
    if (sectionIds.includes(hashId)) return <Navigate to={`/settings/${hashId}${location.search}`} replace />;
    if (isOnboardingQuery && sectionIds.includes('language-model')) {
      return <Navigate to={`/settings/language-model${location.search}`} replace />;
    }
    if (wide && sectionIds.length > 0) return <Navigate to={`/settings/${sectionIds[0]}`} replace />;
  } else if (!sectionIds.includes(section)) {
    return <Navigate to="/settings" replace />;
  }
  const show = (id: string) => section === id;

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-16 flex justify-center">
        <p className="flex items-center gap-3 text-ui text-ink-muted" role="status">
          <span className="ui-spinner" aria-hidden="true" />
          Loading settings…
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="max-w-2xl mx-auto my-12 p-6 rounded-md border border-err/30 bg-err/10 text-center" role="alert">
        <AlertCircle className="w-8 h-8 text-err mx-auto mb-2" />
        <h1 className="text-h3 font-head font-bold text-ink">Settings could not be loaded</h1>
        <p className="text-caption text-ink-muted mt-1">
          {error?.message || 'The library service did not answer.'} Reload the window to try again.
        </p>
      </div>
    );
  }

  const testStatus = testResult ? (
    <Badge tone={testResult.success ? 'ok' : 'err'} role="status">
      {testResult.success ? `Connected in ${testResult.latencyMs} ms` : testResult.message || 'Connection failed'}
    </Badge>
  ) : null;

  const testRow = (
    <SettingRow
      label="Test the connection"
      description="Sends one short request with the details above. Nothing is saved."
    >
      <span aria-live="polite">{testStatus}</span>
      <Button icon={CheckCircle2} loading={testConnection.isPending} onClick={handleTestConnection}>
        {testConnection.isPending ? 'Testing…' : 'Test connection'}
      </Button>
    </SettingRow>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      {/* Header: on a narrow window a category page leads back to the list. "Saved" is announced. */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {section && !wide && (
            <Button variant="quiet" size="sm" icon={ArrowLeft} className="-ms-2 mb-2" onClick={() => navigate('/settings')}>
              All settings
            </Button>
          )}
          <h1 className="font-head text-h1 font-extrabold text-ink tracking-tight">Settings</h1>
          <p className="text-ui text-ink-muted mt-1">
            {section
              ? 'Changes apply as soon as you make them.'
              : 'The language model, imports, read aloud and how DunneLens looks on this device.'}
          </p>
        </div>
        <p role="status" className="min-h-[1.5rem] flex items-center gap-1.5 text-ui-sm text-ink-muted">
          {savedNote ? (
            <>
              <Check className="w-4 h-4 shrink-0" />
              {savedNote}
            </>
          ) : null}
        </p>
      </header>

      {/* Onboarding banner (?onboarding=true, or no model connected yet), on the Language model page */}
      {isOnboarding && !isReaderOnly() && show('language-model') && (
        <Card as="section" padding="lg" aria-labelledby="onboarding-heading" className="mb-6 border-line-strong">
          <div className="flex items-start gap-3">
            <Lens className="w-6 h-6 text-accent-ink shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <h2 id="onboarding-heading" className="font-head text-h3 font-bold text-ink">
                Connect a language model to make Lens Readings
              </h2>
              <p className="text-ui-sm text-ink-muted">
                DunneLens uses a language model to write each Lens Reading. Use an OpenRouter key, or a model that runs
                on this computer through Ollama or LM Studio. Fill in the details below, then choose Save connection.
              </p>
              <p className="text-ui-sm text-ink-muted">
                Without one you can still import books and read their original text.
              </p>
            </div>
          </div>
          <div className="mt-3 ps-7 flex flex-wrap gap-2">
            <Button variant="quiet" trailingIcon={ArrowRight} onClick={handleSkipOnboarding}>
              Skip for now
            </Button>
          </div>
        </Card>
      )}

      {!section ? (
        <SettingsNav items={sections} showMeta />
      ) : (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start">
        {wide && (
          <div className="lg:sticky lg:top-[calc(var(--shell-toolbar-h,0rem)+1rem)]">
            <SettingsNav items={sections} current={section} />
          </div>
        )}

        <div className="min-w-0 space-y-6">
          {show('appearance') && <AppearanceSection id="appearance" />}

          {/* Language model */}
          {show('language-model') && (
          <SettingsSection
            id="language-model"
            icon={Cpu}
            title="Language model"
            description="The model that writes Lens Readings. Its details are saved together, with Save connection."
          >
            <SettingRow
              label="Provider"
              labelId="provider-label"
              description={
                provider === 'openrouter'
                  ? 'OpenRouter, a cloud service that runs many models.'
                  : 'A model on this computer or your network with an OpenAI-compatible API.'
              }
            >
              <Segmented
                label="Provider"
                value={provider}
                onChange={(next) => {
                  setProvider(next);
                  setTestResult(null);
                }}
                options={[
                  { value: 'openrouter', label: 'OpenRouter (cloud)', icon: Cloud },
                  { value: 'local', label: 'Local', icon: Cpu },
                ]}
              />
            </SettingRow>

            {provider === 'openrouter' && (
              <>
                <SettingRow
                  label="OpenRouter API key"
                  htmlFor="openrouter-api-key"
                  description="Kept in your system keychain on this device and sent only to OpenRouter."
                  below={
                    <div className="relative max-w-xl">
                      <Input
                        className="!pe-11 font-mono"
                        id="openrouter-api-key"
                        type={showOpenrouterKey ? 'text' : 'password'}
                        value={openrouterApiKey}
                        onChange={(e) => {
                          setOpenrouterApiKey(e.target.value);
                          setTestResult(null);
                        }}
                        placeholder="sk-or-v1-…"
                        autoComplete="off"
                      />
                      <IconButton
                        icon={showOpenrouterKey ? EyeOff : Eye}
                        size="sm"
                        label={showOpenrouterKey ? 'Hide API key' : 'Show API key'}
                        className="!absolute end-1.5 top-1/2 -translate-y-1/2"
                        onClick={() => setShowOpenrouterKey((prev) => !prev)}
                      />
                    </div>
                  }
                />

                <SettingRow
                  label="Model"
                  htmlFor="openrouter-model"
                  description="An OpenRouter model id. Pick a suggestion or type another."
                  below={
                    <div className="space-y-2">
                      <div className="max-w-xl">
                        <Input
                          className="font-mono"
                          id="openrouter-model"
                          type="text"
                          value={openrouterModel}
                          onChange={(e) => {
                            setOpenrouterModel(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder="deepseek/deepseek-v4-flash"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Suggested models">
                        <span className="text-caption text-ink-muted">Suggestions:</span>
                        {OPENROUTER_MODEL_PRESETS.map((p) => (
                          <Chip
                            key={p.model}
                            pressed={openrouterModel === p.model}
                            onClick={() => {
                              setOpenrouterModel(p.model);
                              setTestResult(null);
                            }}
                          >
                            {p.label}
                          </Chip>
                        ))}
                      </div>
                    </div>
                  }
                />
                {testRow}
              </>
            )}

            {provider === 'local' && (
              <>
                <SettingRow label="Program" labelId="local-preset-label" description="Fills in the usual address for Ollama or LM Studio.">
                  <div className="flex flex-wrap gap-2" role="group" aria-labelledby="local-preset-label">
                    {(['ollama', 'lmstudio', 'custom'] as const).map((preset) => (
                      <Chip key={preset} pressed={localPreset === preset} onClick={() => handleApplyLocalPreset(preset)}>
                        {preset === 'ollama' ? 'Ollama' : preset === 'lmstudio' ? 'LM Studio' : 'Other'}
                      </Chip>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  label="Address"
                  htmlFor="local-base-url"
                  description="The base URL of the OpenAI-compatible API."
                  below={
                    <div className="max-w-xl">
                      <Input
                        className="font-mono"
                        id="local-base-url"
                        type="text"
                        value={localBaseUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLocalBaseUrl(val);
                          setTestResult(null);
                          if (localPreset === 'ollama' && val !== 'http://127.0.0.1:11434/v1') {
                            setLocalPreset('custom');
                          } else if (localPreset === 'lmstudio' && val !== 'http://127.0.0.1:1234/v1') {
                            setLocalPreset('custom');
                          }
                        }}
                        placeholder="http://127.0.0.1:11434/v1"
                      />
                    </div>
                  }
                />

                <SettingRow
                  label="Model"
                  htmlFor="local-model"
                  description="The model name as the program lists it, such as llama3, mistral or qwen2.5."
                  below={
                    <div className="max-w-xl">
                      <Input
                        className="font-mono"
                        id="local-model"
                        type="text"
                        value={localModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLocalModel(val);
                          setTestResult(null);
                          if (localPreset === 'ollama' && val !== 'llama3') {
                            setLocalPreset('custom');
                          }
                        }}
                        placeholder="llama3"
                      />
                    </div>
                  }
                />

                <SettingRow
                  label="API key (optional)"
                  htmlFor="local-api-key"
                  description="Only needed when the program sits behind a proxy that asks for one."
                  below={
                    <div className="relative max-w-xl">
                      <Input
                        className="!pe-11 font-mono"
                        id="local-api-key"
                        type={showLocalKey ? 'text' : 'password'}
                        value={localApiKey}
                        onChange={(e) => {
                          setLocalApiKey(e.target.value);
                          setTestResult(null);
                        }}
                        placeholder="Optional"
                        autoComplete="off"
                      />
                      <IconButton
                        icon={showLocalKey ? EyeOff : Eye}
                        size="sm"
                        label={showLocalKey ? 'Hide API key' : 'Show API key'}
                        className="!absolute end-1.5 top-1/2 -translate-y-1/2"
                        onClick={() => setShowLocalKey((prev) => !prev)}
                      />
                    </div>
                  }
                />
                {testRow}

                <SettingRow
                  label="Wait for an answer"
                  htmlFor="local-timeout-select"
                  description="How long DunneLens waits for the model to finish one request. A chapter that gets no answer in that time is tried once more, then marked Failed. A model on this computer writing a long chapter can need a minute or more, longer while it first loads."
                  below={
                    <p className="text-caption text-ink-muted max-w-2xl">
                      Saved as soon as you choose.{' '}
                      <Link to="/help?topic=local-model-wait" className="underline font-semibold">
                        How to choose
                      </Link>
                    </p>
                  }
                >
                  <Select
                    id="local-timeout-select"
                    value={String(localTimeoutMs)}
                    onChange={(e) => {
                      const ms = Number(e.target.value);
                      setLocalTimeoutMs(ms);
                      void applySetting({ local: { timeoutMs: ms } });
                    }}
                  >
                    {localWaitChoices(localTimeoutMs).map((ms) => (
                      <option key={ms} value={String(ms)}>
                        {formatWait(ms)}{ms === LOCAL_WAIT_DEFAULT_MS ? ' (recommended)' : ''}
                      </option>
                    ))}
                  </Select>
                </SettingRow>
              </>
            )}
            <div className="pt-4 flex flex-wrap items-center justify-end gap-3">
              <p className="text-caption text-ink-muted" aria-live="polite">
                {connectionDirty ? 'Changes not saved yet.' : 'Saved.'}
              </p>
              <Button variant="main" loading={updateSettings.isPending} onClick={handleSaveConnection}>
                Save connection
              </Button>
            </div>
          </SettingsSection>
          )}

          {/* Imports */}
          {show('imports') && (
          <SettingsSection
            id="imports"
            icon={Sliders}
            title="Imports"
            description="Changes apply to the next import."
          >
            <SettingRow
              label="Largest file"
              htmlFor="import-size-input"
              description="Files are parsed in memory, so a lower limit keeps the app responsive. 50 to 200 MB."
              below={
                <div className="max-w-xl space-y-1">
                  <input
                    type="range"
                    min={50}
                    max={200}
                    step={5}
                    value={importSize}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setImportSize(val);
                      applySoon('importMaxSizeMB', { importMaxSizeMB: val });
                    }}
                    className="w-full accent-accent cursor-pointer h-2 bg-subtle rounded-lg"
                    aria-label="Largest import file, in megabytes"
                  />
                  <div className="flex justify-between text-micro text-ink-muted">
                    <span>50 MB (default)</span>
                    <span>200 MB</span>
                  </div>
                </div>
              }
            >
              <Input
                className="!w-24 text-right font-mono"
                id="import-size-input"
                type="number"
                min={50}
                max={200}
                step={5}
                value={importSize}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10);
                  if (!isNaN(val)) {
                    setImportSize(val);
                  }
                }}
                onBlur={() => {
                  const val = Math.min(200, Math.max(50, importSize || 50));
                  setImportSize(val);
                  if (val !== settings?.importMaxSizeMB) void applySetting({ importMaxSizeMB: val });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              <span className="text-ui text-ink-muted">MB</span>
            </SettingRow>
            <SettingRow
              label="Find tables in PDFs"
              htmlFor="pdf-tables-toggle"
              description="Tables drawn with lines or cell borders become real tables, marked “Detected table” in the original text, with the page’s own lines one click away. Tables laid out with spaces only are not found. Applies to the next import; turn it off if a PDF’s tables come out wrong."
            >
              <Switch id="pdf-tables-toggle" checked={pdfTableDetection} onCheckedChange={(v) => {
                  setPdfTableDetection(v);
                  void applySetting({ pdfTableDetection: v });
                }}
              />
            </SettingRow>
            <SettingRow
              label="Read formulas in PDFs"
              htmlFor="pdf-maths-toggle"
              description="Reads the formulas on each page as LaTeX, so the Lens Reading gets them as formulas rather than scattered symbols. The original text is never changed: Research shows the page’s own text, with “Show typeset formulas” to see what was read. Slow (several seconds a page) and often wrong on tables and diagrams, so it is off. Applies to the next import."
            >
              <Switch id="pdf-maths-toggle" checked={pdfMathExtraction} onCheckedChange={(v) => {
                  setPdfMathExtraction(v);
                  void applySetting({ pdfMathExtraction: v });
                }}
              />
            </SettingRow>
          </SettingsSection>
          )}

          {/* Editing the Lens Reading */}
          {show('editing') && (
          <SettingsSection id="editing" icon={Feather} title="Editing">
            <SettingRow
              label="Place copied text near its source"
              htmlFor="quote-placement-toggle"
              description="When you copy a passage from Research into the Lens Reading, it goes just below the paragraph about that passage, or where it falls in the original if no paragraph is about it. Off: it goes at the end of the chapter. Either way you can move it afterwards with Edit."
            >
              <Switch id="quote-placement-toggle" checked={placeQuotesNearSource} onCheckedChange={(v) => {
                  setPlaceQuotesNearSource(v);
                  void applySetting({ placeQuotesNearSource: v });
                }}
              />
            </SettingRow>
          </SettingsSection>
          )}

          {/* Performance */}
          {show('performance') && (
          <SettingsSection id="performance" icon={Zap} title="Performance">
            <SettingRow
              label="Make two Lens Readings at once"
              htmlFor="parallel-synthesis-toggle"
              description="Runs two books from the import queue side by side. Uses much more processor time and memory; best with 16 GB of RAM or more."
            >
              <Switch id="parallel-synthesis-toggle" checked={parallelBookSynthesis} onCheckedChange={(v) => {
                  setParallelBookSynthesis(v);
                  void applySetting({ parallelBookSynthesis: v });
                }}
              />
            </SettingRow>
            <SettingRow
              label="Match sentences in the background"
              htmlFor="match-sentences-toggle"
              description="Finds the matching sentences of chapters made before Compare could follow sentence by sentence, so Compare is ready when you open it. Works through them once, only while no import, compression or read aloud is running. Your text is not changed. Turn it off if this computer gets slow; Compare then matches a chapter when you open it."
            >
              <Switch id="match-sentences-toggle" checked={matchSentences} onCheckedChange={(v) => {
                  setMatchSentences(v);
                  void applySetting({ matchSentencesInBackground: v });
                }}
              />
            </SettingRow>
            <SettingRow
              label="Unload search models after"
              htmlFor="unload-after-select"
              description="The search and source-checking models use about 1 GB of memory each while loaded. Unloading them sooner frees memory; the next import or search then waits while they load again."
              below={
                <p className="text-caption text-ink-muted max-w-2xl">
                  <ModelReloadNote status={modelMemory.data} />{' '}
                  <Link to="/help?topic=model-memory" className="underline font-semibold">
                    How to choose
                  </Link>
                </p>
              }
            >
              <Select
                id="unload-after-select"
                value={unloadAfter}
                onChange={(e) => {
                  const val = e.target.value as UnloadAfter;
                  setUnloadAfter(val);
                  void applySetting({ models: { unloadAfter: val } });
                }}
              >
                <option value="auto">Automatic (recommended)</option>
                <option value="2">2 minutes idle</option>
                <option value="10">10 minutes idle</option>
                <option value="30">30 minutes idle</option>
                <option value="never">Only when DunneLens quits</option>
              </Select>
            </SettingRow>
          </SettingsSection>
          )}

          {show('sharing') && settings && <SharingSection settings={settings} onApply={applySetting} />}
          {show('models') && <ModelFolderSection />}

          {/* Read aloud */}
          {show('read-aloud') && (
          <SettingsSection
            id="read-aloud"
            icon={ReadAloud}
            title="Read aloud"
            description={isReaderOnly() ? "Chapters are read by this device's own voice." : 'Voices are made on this computer by the Kokoro-82M model.'}
          >
            {!isReaderOnly() && (
            <SettingRow label="Read aloud" htmlFor="tts-enabled-toggle" description="Shows the player in the Reader.">
              <Switch id="tts-enabled-toggle" checked={ttsEnabled} onCheckedChange={(v) => {
                  setTtsEnabled(v);
                  void applySetting({ tts: { enabled: v } });
                }}
              />
            </SettingRow>
            )}

            {(ttsEnabled || isReaderOnly()) && (
              <SettingRow
                label="Start reading when I click the text"
                htmlFor="tts-click-toggle"
                description="Off: a click only marks the sentence to start from. Then choose Play or Listen, or press Space. With text selected, they read that."
              >
                <Switch id="tts-click-toggle" checked={readOnClick} onCheckedChange={setReadOnClick} />
              </SettingRow>
            )}

            {ttsEnabled && !isReaderOnly() && (
              <>
                <SettingRow label="Voice" htmlFor="tts-default-voice" description="Used for books you open from now on.">
                  <Select id="tts-default-voice" value={ttsDefaultVoice} onChange={(e) => {
                      setTtsDefaultVoice(e.target.value);
                      void applySetting({ tts: { defaultVoice: e.target.value } });
                    }}
                  >
                    {TTS_VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                </SettingRow>

                <SettingRow label="Speed" htmlFor="tts-default-speed" description="0.75× to 2×.">
                  <Select
                    id="tts-default-speed"
                    value={ttsDefaultSpeed}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setTtsDefaultSpeed(val);
                      void applySetting({ tts: { defaultSpeed: val } });
                    }}
                  >
                    {TTS_SPEEDS.map((sp) => (
                      <option key={sp} value={sp}>
                        {formatSpeed(sp)}
                      </option>
                    ))}
                  </Select>
                </SettingRow>

                <SettingRow
                  label="Follow the spoken sentence"
                  htmlFor="tts-autoscroll-toggle"
                  description="Scrolls the Reader so the sentence being read stays in view."
                >
                  <Switch id="tts-autoscroll-toggle" checked={ttsAutoScroll} onCheckedChange={(v) => {
                    setTtsAutoScroll(v);
                    void applySetting({ tts: { autoScroll: v } });
                  }}
                />
                </SettingRow>

                <SettingRow
                  label="Keep the voice model loaded"
                  htmlFor="tts-keep-loaded-toggle"
                  description="Starts speaking 1.5 to 2 seconds sooner, but keeps about 450 MB of memory in use."
                >
                  <Switch id="tts-keep-loaded-toggle" checked={ttsKeepLoaded} onCheckedChange={(v) => {
                    setTtsKeepLoaded(v);
                    void applySetting({ tts: { keepLoaded: v } });
                  }}
                />
                </SettingRow>

                <SettingRow
                  label="Audio cache limit"
                  htmlFor="tts-cache-size-input"
                  description="Disk space for sentences already spoken, so they play again at once. 100 to 5,000 MB."
                  below={
                    <div className="max-w-xl space-y-1">
                      <input
                        type="range"
                        min={100}
                        max={5000}
                        step={100}
                        value={ttsCacheMaxMB}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setTtsCacheMaxMB(val);
                          applySoon('ttsCacheMaxMB', { tts: { cacheMaxMB: val } });
                        }}
                        className="w-full accent-accent cursor-pointer h-2 bg-subtle rounded-lg"
                        aria-label="Audio cache limit, in megabytes"
                      />
                      <div className="flex justify-between text-micro text-ink-muted">
                        <span>100 MB</span>
                        <span>500 MB (default)</span>
                        <span>5,000 MB</span>
                      </div>
                    </div>
                  }
                >
                  <Input
                    className="!w-24 text-right font-mono"
                    id="tts-cache-size-input"
                    type="number"
                    min={100}
                    max={5000}
                    step={100}
                    value={ttsCacheMaxMB}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (!isNaN(val)) setTtsCacheMaxMB(val);
                    }}
                    onBlur={() => {
                      const val = Math.min(5000, Math.max(100, ttsCacheMaxMB || 500));
                      setTtsCacheMaxMB(val);
                      if (val !== settings?.tts?.cacheMaxMB) void applySetting({ tts: { cacheMaxMB: val } });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                  />
                  <span className="text-ui text-ink-muted">MB</span>
                </SettingRow>

                <SettingRow
                  label="Clear the audio cache"
                  description="Deletes the saved audio now. Sentences are made again when next read."
                >
                  {showClearCacheConfirm ? (
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm clearing the audio cache">
                      <span className="text-ui-sm text-ink">Delete all saved audio?</span>
                      <Button variant="danger" size="sm" icon={Trash2} loading={clearTtsCache.isPending} onClick={handleClearCache}>
                        {clearTtsCache.isPending ? 'Clearing…' : 'Delete'}
                      </Button>
                      <Button variant="quiet" size="sm" onClick={() => setShowClearCacheConfirm(false)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button variant="danger" icon={Trash2} disabled={clearTtsCache.isPending} onClick={() => setShowClearCacheConfirm(true)}>
                      Clear cache
                    </Button>
                  )}
                </SettingRow>
              </>
            )}
          </SettingsSection>
          )}

          {/* Sounds */}
          {show('sounds') && (
          <SettingsSection
            id="sounds"
            icon={Volume2}
            title="Sounds"
            description="Short sounds for clicks, finished tasks and theme changes. Kept on this device only."
          >
            <SettingRow label="Interface sounds" htmlFor="sound-effects-toggle" description="Turn all interface sounds on or off.">
              <Switch id="sound-effects-toggle" checked={soundSettings.enabled} onCheckedChange={handleToggleSoundEnabled} />
            </SettingRow>

            {soundSettings.enabled && (
              <>
                <SettingRow
                  label="Volume"
                  htmlFor="sound-volume-slider"
                  description="0% is silent."
                  below={
                    <div className="max-w-xl space-y-1">
                      <input
                        id="sound-volume-slider"
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={soundSettings.volume}
                        onChange={(e) => handleSoundVolumeChange(parseInt(e.target.value, 10))}
                        className="w-full accent-accent cursor-pointer h-2 bg-subtle rounded-lg"
                      />
                      <div className="flex justify-between text-micro text-ink-muted">
                        <span>0%</span>
                        <span>24% (default)</span>
                        <span>100%</span>
                      </div>
                    </div>
                  }
                >
                  <span className="font-mono text-ui font-semibold text-ink tabular-nums">{soundSettings.volume}%</span>
                </SettingRow>

                <SettingRow
                  label="Sound on theme change"
                  htmlFor="sound-theme-switch-toggle"
                  description="Plays the theme's own short motif when you switch themes."
                >
                  <Switch
                    id="sound-theme-switch-toggle"
                    checked={soundSettings.themeSwitchEnabled}
                    onCheckedChange={handleToggleThemeSwitchSound}
                  />
                </SettingRow>

                <SettingRow label="Theme motif" description="Hear the current theme's motif.">
                  <Button variant="quiet" icon={Volume2} onClick={handlePreviewThemeSignature}>
                    Play motif
                  </Button>
                </SettingRow>
              </>
            )}
          </SettingsSection>
          )}

          {show('accessibility') && <AccessibilitySection id="accessibility" />}

          {/* Privacy */}
          {show('privacy') && (
          <SettingsSection
            id="privacy"
            icon={Shield}
            title="Privacy"
            description="What stays on this computer and what leaves it."
          >
            <ul className="pt-4 space-y-3">
              {PRIVACY_POINTS.map((point) => (
                <li key={point.title} className="flex items-start gap-2.5">
                  <Check className="w-4 h-4 mt-1 shrink-0 text-ink-muted" />
                  <div className="min-w-0">
                    <p className="text-ui font-semibold text-ink">{point.title}</p>
                    <p className="text-caption text-ink-muted mt-0.5">{point.body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </SettingsSection>
          )}

          {/* Setup and reset */}
          {show('setup') && (
          <SettingsSection id="setup" icon={History} title="Setup and reset">
            <SettingRow
              label="Run setup again"
              description="Shows the start page with the setup steps. Your books and settings are kept."
            >
              <Button icon={RotateCw} onClick={handleRunSetupAgain}>
                Run setup again
              </Button>
            </SettingRow>

            <SettingRow
              label="Reset settings"
              description="Puts the language model, imports, performance, read-aloud and sound settings back to their defaults. Your books are kept."
            >
              {showResetConfirm ? (
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm reset">
                  <span className="text-ui-sm text-ink">Reset these settings?</span>
                  <Button variant="danger" size="sm" icon={RotateCw} loading={resetSettings.isPending} onClick={handleResetConfirm}>
                    Reset
                  </Button>
                  <Button variant="quiet" size="sm" onClick={() => setShowResetConfirm(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button variant="danger" icon={RotateCw} disabled={resetSettings.isPending} onClick={() => setShowResetConfirm(true)}>
                  Reset to defaults
                </Button>
              )}
            </SettingRow>
          </SettingsSection>
          )}
        </div>
      </div>
      )}
    </div>
  );
};

const PRIVACY_POINTS: { title: string; body: string }[] = [
  {
    title: 'Your library stays on this computer',
    body: 'Books, Lens Readings and reading positions are kept in a database on this computer. DunneLens sends no analytics or telemetry.',
  },
  {
    title: 'Embeddings, text recognition and voices run here',
    body: 'Search embeddings (BGE-M3), text recognition for scanned pages and read-aloud voices (Kokoro) run in DunneLens\'s helper process on this computer.',
  },
  {
    title: 'OpenRouter receives the text being compressed',
    body: 'With OpenRouter, the passages of each chapter being made into a Lens Reading are sent to OpenRouter over HTTPS. Your files themselves are not uploaded.',
  },
  {
    title: 'A local model keeps everything on your machine',
    body: 'With a local provider, requests go only to the address you enter under Language model.',
  },
];

export default SettingsRoute;
