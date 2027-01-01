import React, { useState } from 'react';
import {
  Cloud,
  Server,
  Eye,
  EyeOff,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  ShieldCheck,
} from '@/components/ui/icons';
import { useSettings } from '../../hooks/useSettings';
import { useSoundStore } from '../../store/useSoundStore';
import { Button, Chip, Field, IconButton, Input, Segmented } from '../ui';

interface StepConnectAIProps {
  aiProvider: 'openrouter' | 'local';
  setAiProvider: (provider: 'openrouter' | 'local') => void;
  openrouterApiKey: string;
  setOpenrouterApiKey: (key: string) => void;
  openrouterModel: string;
  setOpenrouterModel: (model: string) => void;
  localPreset: 'ollama' | 'lmstudio' | 'custom';
  setLocalPreset: (preset: 'ollama' | 'lmstudio' | 'custom') => void;
  localBaseUrl: string;
  setLocalBaseUrl: (url: string) => void;
  localModel: string;
  setLocalModel: (model: string) => void;
}

const OPENROUTER_PRESETS = [
  { label: 'DeepSeek V4 Flash', id: 'deepseek/deepseek-v4-flash' },
  { label: 'Claude Sonnet 5.5', id: 'anthropic/claude-sonnet-5.5' },
  { label: 'Llama 3.3 70B', id: 'meta-llama/llama-3.3-70b-instruct' },
];

export const StepConnectAI: React.FC<StepConnectAIProps> = ({
  aiProvider,
  setAiProvider,
  openrouterApiKey,
  setOpenrouterApiKey,
  openrouterModel,
  setOpenrouterModel,
  localPreset,
  setLocalPreset,
  localBaseUrl,
  setLocalBaseUrl,
  localModel,
  setLocalModel,
}) => {
  const { testConnection } = useSettings();
  const playSound = useSoundStore((s) => s.playSound);

  const [showApiKey, setShowApiKey] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [testStatus, setTestStatus] = useState<{
    state: 'idle' | 'testing' | 'success' | 'error';
    message?: string;
  }>({ state: 'idle' });

  const handleProviderToggle = (provider: 'openrouter' | 'local') => {
    if (provider !== aiProvider) {
      playSound(provider === 'openrouter' ? 'ui.toggle.on' : 'ui.toggle.off');
      setAiProvider(provider);
      setTestStatus({ state: 'idle' });
    }
  };

  const handleToggleGuide = () => {
    const nextState = !guideOpen;
    playSound(nextState ? 'panel.open' : 'panel.close');
    setGuideOpen(nextState);
  };

  const handleSelectLocalPreset = (preset: 'ollama' | 'lmstudio' | 'custom') => {
    playSound('ui.button.primary');
    setLocalPreset(preset);
    if (preset === 'ollama') {
      setLocalBaseUrl('http://127.0.0.1:11434/v1');
      if (!localModel || localModel === 'local-model') {
        setLocalModel('llama3');
      }
    } else if (preset === 'lmstudio') {
      setLocalBaseUrl('http://127.0.0.1:1234/v1');
      if (!localModel || localModel === 'llama3') {
        setLocalModel('local-model');
      }
    }
    setTestStatus({ state: 'idle' });
  };

  const handleTestConnection = async () => {
    if (aiProvider === 'openrouter' && !openrouterApiKey.trim()) {
      playSound('operation.error');
      setTestStatus({
        state: 'error',
        message: 'OpenRouter API key is required to test connection',
      });
      return;
    }

    playSound('ui.button.primary');
    setTestStatus({ state: 'testing' });

    try {
      const payload =
        aiProvider === 'openrouter'
          ? {
              provider: 'openrouter',
              apiKey: openrouterApiKey,
              model: openrouterModel || 'deepseek/deepseek-v4-flash',
            }
          : {
              provider: 'local',
              baseUrl: localBaseUrl || 'http://127.0.0.1:11434/v1',
              model: localModel || 'llama3',
            };

      const result = await testConnection.mutateAsync(payload);
      if (result.success) {
        playSound('operation.success');
        setTestStatus({
          state: 'success',
          message: result.message || `Connected successfully (${result.latencyMs ?? 0}ms)`,
        });
      } else {
        playSound('operation.error');
        setTestStatus({
          state: 'error',
          message: result.message || 'Connection test failed. Check settings.',
        });
      }
    } catch (err: unknown) {
      playSound('operation.error');
      const errMessage = err instanceof Error ? err.message : 'Connection failed';
      setTestStatus({
        state: 'error',
        message: errMessage,
      });
    }
  };

  return (
    <div className="flex flex-col">
            {/* Segmented Control Toggle */}
      <div className="flex justify-center mb-4">
        <Segmented
          label="AI provider"
          value={aiProvider}
          onChange={handleProviderToggle}
          options={[
            { value: 'openrouter', label: 'Cloud (OpenRouter)', icon: Cloud },
            { value: 'local', label: 'Local (Ollama / LM Studio)', icon: Server },
          ]}
        />
      </div>

      {/* Configuration View Area */}
      <div className="space-y-4 max-w-lg mx-auto w-full flex-1">
        {aiProvider === 'openrouter' ? (
          <div className="space-y-3.5">
            {/* API Key Input */}
            <Field label="OpenRouter API key" hint="Stored in your system keychain on this device." className="text-left">
              <div className="relative">
                <Input
                  type={showApiKey ? 'text' : 'password'}
                  className="!pr-11 font-mono"
                  value={openrouterApiKey}
                  onChange={(e) => {
                    setOpenrouterApiKey(e.target.value);
                    setTestStatus({ state: 'idle' });
                  }}
                  placeholder="sk-or-v1-..."
                />
                <IconButton
                  icon={showApiKey ? EyeOff : Eye}
                  size="sm"
                  label={showApiKey ? 'Hide API key' : 'Show API key'}
                  className="!absolute right-1.5 top-1/2 -translate-y-1/2"
                  onClick={() => setShowApiKey(!showApiKey)}
                />
              </div>
            </Field>

            {/* Model Selection */}
            <div className="space-y-1.5 text-left">
              <div className="text-xs font-medium text-ink flex items-center justify-between">
                <span>Model preset</span>
                <span className="text-[10px] font-mono text-ink-muted truncate max-w-[200px]">{openrouterModel}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {OPENROUTER_PRESETS.map((p) => {
                  const isCurrent =
                    openrouterModel === p.id ||
                    (p.id === 'deepseek/deepseek-v4-flash' && openrouterModel === 'deepseek/deepseek-chat');
                  return (
                    <Chip
                      key={p.id}
                      pressed={isCurrent}
                      onClick={() => {
                        playSound('ui.button.primary');
                        setOpenrouterModel(p.id);
                      }}
                    >
                      {p.label}
                    </Chip>
                  );
                })}
              </div>
            </div>

            {/* Collapsible OpenRouter Guide Accordion */}
            <div className="rounded-xl border border-line/60 bg-[rgb(var(--surface)/0.50)] overflow-hidden text-left">
              <button
                type="button"
                onClick={handleToggleGuide}
                aria-expanded={guideOpen}
                className="w-full flex items-center justify-between p-3 text-xs font-medium text-ink hover:bg-subtle transition-colors"
              >
                <span className="flex items-center gap-1.5 text-accent-ink">
                  <Sparkles className="w-3.5 h-3.5" />
                  How to get an OpenRouter key
                </span>
                {guideOpen ? (
                  <ChevronUp className="w-4 h-4 text-ink-muted" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-ink-muted" />
                )}
              </button>

              {guideOpen && (
                <div className="p-3.5 pt-0 space-y-2 text-[11px] text-ink-muted border-t border-line/40">
                  <ol className="list-decimal list-inside space-y-1.5 pl-1">
                    <li>
                      Visit the{' '}
                      <a
                        href="https://openrouter.ai/keys"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-accent underline hover:opacity-80"
                      >
                        OpenRouter API Keys page <ExternalLink className="w-3 h-3" />
                      </a>
                    </li>
                    <li>Create an account and generate a new key with spending limits.</li>
                    <li>
                      Paste your key above. It is kept in your system keychain on this device
                      and sent only to OpenRouter.
                    </li>
                  </ol>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            {/* Preset Selector */}
            <div className="space-y-1.5 text-left">
              <div className="text-xs font-medium text-ink">Local provider</div>
              <div className="grid grid-cols-3 gap-2">
                {(['ollama', 'lmstudio', 'custom'] as const).map((preset) => {
                  const isCurrent = localPreset === preset;
                  return (
                    <Chip key={preset} pressed={isCurrent} className="justify-center" onClick={() => handleSelectLocalPreset(preset)}>
                      {preset === 'ollama' ? 'Ollama' : preset === 'lmstudio' ? 'LM Studio' : 'Other'}
                    </Chip>
                  );
                })}
              </div>
            </div>

            {/* Base URL Input */}
            <Field label="Local API base URL" className="text-left">
              <Input
                type="text"
                className="font-mono"
                value={localBaseUrl}
                onChange={(e) => {
                  setLocalBaseUrl(e.target.value);
                  setTestStatus({ state: 'idle' });
                }}
                placeholder="http://127.0.0.1:11434/v1"
              />
            </Field>

            {/* Model Name Input */}
            <Field label="Model name" className="text-left">
              <Input
                type="text"
                className="font-mono"
                value={localModel}
                onChange={(e) => {
                  setLocalModel(e.target.value);
                  setTestStatus({ state: 'idle' });
                }}
                placeholder="llama3"
              />
            </Field>

            {/* Privacy Guarantee Note */}
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-[rgb(var(--surface)/0.40)] border border-line/40 text-[11px] text-ink-muted">
              <ShieldCheck className="w-4 h-4 text-accent flex-shrink-0" />
              <span>Your text goes only to the server you set here, not to a cloud service.</span>
            </div>
          </div>
        )}

        {/* Test Connection Button & Status */}
        <div className="pt-1 flex flex-col items-center gap-2">
          <Button icon={CheckCircle2} loading={testStatus.state === 'testing'} onClick={handleTestConnection}>
            {testStatus.state === 'testing' ? 'Verifying endpoint…' : 'Test connection'}
          </Button>

          {testStatus.state === 'success' && (
            <div role="status" className="flex items-center gap-1.5 text-caption text-ok">
              <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
              <span>{testStatus.message}</span>
            </div>
          )}

          {testStatus.state === 'error' && (
            <div role="alert" className="flex items-center gap-1.5 text-caption text-warn">
              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
              <span>{testStatus.message}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
