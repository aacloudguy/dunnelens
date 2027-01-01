import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, HelpCircle } from '@/components/ui/icons';
import { Lockup } from '../brand/Lockup';
import { Button } from '../ui';
import { useResourceStore } from '../../store/useResourceStore';
import { THEME_CATALOG, useThemeStore } from '../../store/useThemeStore';
import { useSettings } from '../../hooks/useSettings';
import { useSoundStore } from '../../store/useSoundStore';
import { soundSetForTheme } from '../../audio/soundEvents';
import type { ThemePreference } from '../../types/domain';
import { StepModels } from './StepModels';
import { StepTheme } from './StepTheme';
import { StepConnectAI } from './StepConnectAI';
import { StepStarterPack } from './StepStarterPack';
import { StartHelp } from './StartHelp';

type StepId = 'models' | 'look' | 'ai' | 'samples';
type StarterStatus = 'idle' | 'installing' | 'installed' | 'skipped';

export const ONBOARDING_DONE_KEYS = ['dunnelens.onboarding.completed', 'dunnelens.onboarding.dismissed', 'dunnelens_onboarding_skipped'];

export function markOnboardingDone() {
  try {
    for (const k of ONBOARDING_DONE_KEYS) localStorage.setItem(k, 'true');
  } catch {
    // Storage blocked: the start page shows again next time, which is harmless.
  }
}

interface StepDef {
  id: StepId;
  title: string;
  /** Plain-text status: the state is never shown by the mark alone. */
  status: string;
  done: boolean;
  optional?: boolean;
}

/**
 * The start page (Phase 4.4, DunneCorp UI standard section 9). A centred column, not the main
 * shell with everything emptied: the lockup, what DunneLens is for, and the setup steps. The
 * models are required; the look, the language model and the sample books can be done later.
 */
export function StartPage({ onDone }: { onDone: () => void }) {
  const status = useResourceStore((s) => s.status);
  const fetchStatus = useResourceStore((s) => s.fetchStatus);
  const isDownloading = useResourceStore((s) => s.isDownloading);
  const preference = useThemeStore((s) => s.preference);
  const setTheme = useThemeStore((s) => s.setTheme);
  const playThemeSwitch = useSoundStore((s) => s.playThemeSwitch);
  const { settings, updateSettings } = useSettings();

  const modelsReady = !!status?.allInstalled;

  // Language model connection (persisted when the step is saved or the page is left).
  const [aiProvider, setAiProvider] = useState<'openrouter' | 'local'>('openrouter');
  const [openrouterApiKey, setOpenrouterApiKey] = useState('');
  const [openrouterModel, setOpenrouterModel] = useState('deepseek/deepseek-v4-flash');
  const [localPreset, setLocalPreset] = useState<'ollama' | 'lmstudio' | 'custom'>('ollama');
  const [localBaseUrl, setLocalBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [localModel, setLocalModel] = useState('llama3');
  const [aiSaved, setAiSaved] = useState(false);
  const [starter, setStarter] = useState<StarterStatus>('idle');
  const [starterProgress, setStarterProgress] = useState(0);
  const [lookChosen, setLookChosen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    if (!settings || hydrated.current) return;
    hydrated.current = true;
    if (settings.aiProvider === 'local' || settings.aiProvider === 'ollama') setAiProvider('local');
    const key = settings.openrouter?.apiKey || settings.openrouterApiKey || '';
    if (key) setOpenrouterApiKey(key);
    if (settings.openrouter?.model) setOpenrouterModel(settings.openrouter.model);
    if (settings.local?.baseUrl || settings.localBaseUrl) setLocalBaseUrl(settings.local?.baseUrl || settings.localBaseUrl || '');
    if (settings.local?.model) setLocalModel(settings.local.model);
    const p = settings.local?.preset;
    if (p === 'ollama' || p === 'lmstudio' || p === 'custom') setLocalPreset(p);
    // Not the address: the backend always fills in a default one, so a fresh install would read as saved.
    if (settings.aiConfigured) setAiSaved(true);
  }, [settings]);

  // While models download, keep their status fresh.
  useEffect(() => {
    if (!isDownloading) return;
    const t = setInterval(() => void fetchStatus(), 1500);
    return () => clearInterval(t);
  }, [isDownloading, fetchStatus]);

  const aiConfigured = aiProvider === 'openrouter' ? openrouterApiKey.trim() !== '' : localBaseUrl.trim() !== '';

  const steps: StepDef[] = useMemo(
    () => [
      {
        id: 'models',
        title: 'Download the reading models',
        status: modelsReady ? 'Installed' : isDownloading ? `Downloading, ${(status?.overallProgress || 0).toFixed(0)}%` : 'Needed before you can read',
        done: modelsReady,
      },
      {
        id: 'look',
        title: 'Choose a look',
        status: `${THEME_CATALOG[preference].name}${lookChosen ? '' : ' (you can change it any time)'}`,
        done: lookChosen,
        optional: true,
      },
      {
        id: 'ai',
        title: 'Connect a language model',
        status: aiSaved ? (aiProvider === 'openrouter' ? 'OpenRouter, saved' : 'Local server, saved') : 'Not set. Needed to make Lens Readings',
        done: aiSaved,
        optional: true,
      },
      {
        id: 'samples',
        title: 'Add the sample books',
        status: starter === 'installed' ? 'Added to your library' : starter === 'installing' ? 'Adding…' : starter === 'skipped' ? 'Skipped' : 'Optional',
        done: starter === 'installed',
        optional: true,
      },
    ],
    [modelsReady, isDownloading, status?.overallProgress, preference, lookChosen, aiSaved, aiProvider, starter],
  );

  const [open, setOpen] = useState<StepId>(() => (modelsReady ? 'look' : 'models'));

  const persistAi = async () => {
    try {
      await updateSettings.mutateAsync({
        aiProvider,
        openrouter: { apiKey: openrouterApiKey, model: openrouterModel },
        local: { preset: localPreset, baseUrl: localBaseUrl, model: localModel },
      });
      setAiSaved(aiConfigured);
      return true;
    } catch (err) {
      console.warn('[StartPage] could not save the language model settings', err);
      return false;
    }
  };

  const chooseLook = (t: ThemePreference) => {
    setTheme(t);
    setLookChosen(true);
    playThemeSwitch(soundSetForTheme(useThemeStore.getState().theme));
  };

  const finish = async () => {
    if (aiConfigured && !aiSaved) await persistAi();
    markOnboardingDone();
    onDone();
  };

  if (showHelp) {
    return (
      <div className="start">
        <header className="start-band on-chrome" data-tauri-drag-region>
          <Lockup size="sm" />
          <span className="start-band-end">
            <Button variant="quiet" size="sm" icon={ArrowLeft} onClick={() => setShowHelp(false)}>
              Back to setup
            </Button>
          </span>
        </header>
        <main id="main" className="start-help">
          <StartHelp onClose={() => setShowHelp(false)} />
        </main>
      </div>
    );
  }

  return (
    <div className="start">
      <header className="start-band on-chrome" data-tauri-drag-region>
        <Lockup size="sm" />
        <span className="start-band-end">
          <Button variant="quiet" size="sm" icon={HelpCircle} onClick={() => setShowHelp(true)}>
            Help
          </Button>
        </span>
      </header>

      <main id="main" className="start-col" aria-labelledby="start-title">
        <div className="start-hero">
          <img src="/app-icon.svg" alt="" className="start-icon" />
          <div>
            <h1 id="start-title" className="sr-only">Welcome to DunneLens</h1>
            <Lockup size="lg" purpose />
          </div>
        </div>
        <p className="start-lead">
          DunneLens makes a book shorter without losing what it teaches, and every sentence it writes links back to the
          paragraph it came from. The original stays untouched beside it.
        </p>

        <h2 className="start-section">Set up</h2>
        <ol className="start-steps">
          {steps.map((s, i) => {
            const isOpen = open === s.id;
            return (
              <li key={s.id} className="start-step" data-open={isOpen || undefined} data-done={s.done || undefined}>
                <h3>
                  <button
                    type="button"
                    className="start-step-head focus-inset"
                    aria-expanded={isOpen}
                    aria-controls={`step-${s.id}`}
                    onClick={() => setOpen(s.id)}
                  >
                    <span className="start-step-mark" aria-hidden="true">{s.done ? <Check strokeWidth={3} /> : i + 1}</span>
                    <span className="start-step-title">
                      {s.title}
                      <span className="start-step-status">
                        <span className="sr-only">{s.done ? 'Done: ' : 'Not done: '}</span>
                        {s.status}
                      </span>
                    </span>
                    {isOpen ? <ChevronDown className="start-step-caret" /> : <ChevronRight className="start-step-caret" />}
                  </button>
                </h3>
                {isOpen ? (
                  <div id={`step-${s.id}`} className="start-step-body">
                    {s.id === 'models' && <StepModels />}
                    {s.id === 'look' && (
                      <>
                        <StepTheme selectedTheme={preference} onSelectTheme={chooseLook} />
                        <div className="mt-4"><Button icon={ArrowRight} onClick={() => { setLookChosen(true); setOpen('ai'); }}>Next step</Button></div>
                      </>
                    )}
                    {s.id === 'ai' && (
                      <>
                        <StepConnectAI
                          aiProvider={aiProvider}
                          setAiProvider={setAiProvider}
                          openrouterApiKey={openrouterApiKey}
                          setOpenrouterApiKey={(v) => { setOpenrouterApiKey(v); setAiSaved(false); }}
                          openrouterModel={openrouterModel}
                          setOpenrouterModel={setOpenrouterModel}
                          localPreset={localPreset}
                          setLocalPreset={setLocalPreset}
                          localBaseUrl={localBaseUrl}
                          setLocalBaseUrl={(v) => { setLocalBaseUrl(v); setAiSaved(false); }}
                          localModel={localModel}
                          setLocalModel={setLocalModel}
                        />
                        <div className="mt-4 flex flex-wrap gap-3">
                          <Button
                            disabled={!aiConfigured}
                            loading={updateSettings.isPending}
                            onClick={async () => { if (await persistAi()) setOpen('samples'); }}
                          >
                            Save and continue
                          </Button>
                          <Button variant="quiet" onClick={() => setOpen('samples')}>Do this later in Settings</Button>
                        </div>
                      </>
                    )}
                    {s.id === 'samples' && (
                      <StepStarterPack status={starter} progress={starterProgress} setStatus={setStarter} setProgress={setStarterProgress} />
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>

        <div className="start-finish">
          <Button variant="main" size="lg" trailingIcon={ArrowRight} disabled={!modelsReady} onClick={finish} aria-describedby={modelsReady ? undefined : 'start-finish-why'}>
            Open the library
          </Button>
          {!modelsReady ? (
            <p id="start-finish-why" className="text-caption text-ink-muted">Available once the reading models are installed (step 1).</p>
          ) : null}
        </div>
      </main>
    </div>
  );
}
