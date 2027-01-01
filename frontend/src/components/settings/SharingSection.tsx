import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Monitor } from '@/components/ui/icons';
import { usePairTurns, useResumeTurns, useTurns, type Settings, type TurnStatus, type UpdateSettingsPayload } from '../../hooks/useSettings';
import type { NotLetIn, TurnHold } from '../../lib/modelActivity';
import { Badge, Button, Input, Select, Switch } from '../ui';
import { SettingRow, SettingsSection } from './SettingsSection';

const MINUTES = [2, 5, 10, 20, 30, 60];

/** Why another computer does not let DunneLens in, for a badge. */
const NOT_LET_IN: Record<NotLetIn, string> = {
  code: 'Asks for a code',
  too_many: 'Too many wrong codes',
  certificate: 'Shows another certificate',
  outdated: 'Has an older DunneTurnstile',
};

/** A code as it is shown where it was made: 12 digits in groups of four. */
const grouped = (typed: string) => typed.replace(/\D/g, '').slice(0, 12).replace(/(\d{4})(?=\d)/g, '$1 ');

const hostOf = (url?: string | null) => {
  try {
    return new URL(url ?? '').hostname;
  } catch {
    return url ?? '';
  }
};

function StatusBadge({ turn, enabled }: { turn?: TurnStatus; enabled: boolean }) {
  if (!enabled) return <Badge>Off</Badge>;
  if (!turn) return <Badge>Checking…</Badge>;
  if (turn.state === 'paused') return <Badge tone="err">Paused by its owner</Badge>;
  if (turn.state === 'needs_token') return <Badge tone="err">Stopped: {NOT_LET_IN[turn.why ?? 'code'].toLowerCase()}</Badge>;
  if (turn.hold) return <Badge>In line</Badge>;
  if (turn.state === 'active') return <Badge tone="ok">DunneLens has its turn</Badge>;
  if (turn.found === 'present') return <Badge tone="ok">Found: taking turns</Badge>;
  if (turn.found === 'needs_token') return <Badge tone="err">{NOT_LET_IN[turn.why ?? 'code']}</Badge>;
  if (turn.refusal) return <Badge>Can’t give a turn: works without turns</Badge>;
  return <Badge>Not found: works without turns</Badge>;
}

/** What DunneTurnstile answered when it can never grant what DunneLens asks for. */
function Refusal({ text }: { text: string }) {
  return <p className="pb-4 text-caption text-ink-muted max-w-2xl">DunneTurnstile there says: “{text}”.</p>;
}

/**
 * Settings → Sharing computers: turns with other programs through DunneTurnstile, on this computer
 * and on the one the language model runs on (backend/services/ai/turnstile.js). Everything applies
 * at once; the address when its field is left. Another computer is asked over https, and lets
 * DunneLens in after a 12-digit code that its owner makes there.
 */
export function SharingSection({ settings, onApply }: { settings: Settings; onApply: (patch: UpdateSettingsPayload) => Promise<void> }) {
  const saved = settings.turnstile;
  const enabled = saved?.enabled !== false;
  const { data: turns, refetch } = useTurns();
  const resume = useResumeTurns();
  const [address, setAddress] = useState(saved?.modelUrl ?? '');
  const [code, setCode] = useState('');
  const pair = usePairTurns();
  useEffect(() => setAddress(saved?.modelUrl ?? ''), [saved?.modelUrl]);

  const model = turns?.model;
  const local = Boolean(model?.used);
  const elsewhere = local && !model?.here;
  const holds = [model?.hold, turns?.reading.hold].filter((h): h is TurnHold => Boolean(h));
  const apply = async (patch: UpdateSettingsPayload['turnstile']) => {
    await onApply({ turnstile: patch });
    void refetch();
  };
  const saveAddress = () => {
    if (address.trim() !== (saved?.modelUrl ?? '')) void apply({ modelUrl: address.trim() });
  };
  const why = model?.found === 'needs_token' ? (model.why ?? 'code') : null;
  const added = Boolean(saved?.tokenSet && model?.service && saved.tokenUrl === model.service);
  const tokenElsewhere = Boolean(saved?.tokenSet && model?.service && saved.tokenUrl !== model.service);
  // Through a tunnel the other computer's address is this one's, and its name is not known before it lets DunneLens in.
  const there = !model || model.place === 'this computer' ? 'The other computer' : model.place;
  const canEnter = why === 'code' || why === 'certificate' || why === 'too_many';
  const submitCode = () => {
    if (code.replace(/\D/g, '').length === 12) pair.mutate(code, { onSuccess: () => setCode('') });
  };

  return (
    <SettingsSection
      id="sharing"
      icon={Monitor}
      title="Sharing computers"
      description="Optional. When several programs need the same graphics card, DunneTurnstile, a small free program, decides whose turn it is. DunneLens uses it where it is running, and works as usual where it is not. If another computer asks for a code, DunneLens stops there until you enter one."
    >
      <SettingRow
        label="Take turns with other programs"
        htmlFor="turns-toggle"
        description="On: before DunneLens uses a language model or its own reading models, it waits for its turn, so jobs do not slow each other down. Off: DunneLens starts at once, even while another program is using the card."
      >
        <Switch id="turns-toggle" checked={enabled} onCheckedChange={(v) => void apply({ enabled: v })} />
      </SettingRow>

      <SettingRow label="This computer" description="Search, source checks, scanned pages and read aloud.">
        <StatusBadge turn={turns?.reading} enabled={enabled} />
      </SettingRow>
      {enabled && turns?.reading.refusal ? <Refusal text={turns.reading.refusal} /> : null}
      <SettingRow
        label={elsewhere ? `Language model on ${model?.place}` : 'Language model'}
        description={
          !turns || elsewhere
            ? 'Chapters, summaries and questions.'
            : local
              ? 'It runs on this computer, so it shares the turn above.'
              : 'A cloud model needs no turn.'
        }
      >
        {elsewhere ? <StatusBadge turn={model} enabled={enabled} /> : null}
      </SettingRow>
      {enabled && elsewhere && model?.refusal ? <Refusal text={model.refusal} /> : null}
      {holds.length > 0 ? (
        <div className="py-4 flex flex-wrap items-center gap-3" role="status">
          <div className="flex-1 min-w-[15rem] text-ui-sm text-ink">
            {holds.map((h) => (
              <p key={h.text}>
                <span className="font-semibold">{h.text}.</span>{' '}
                {h.state !== 'needs_token'
                  ? h.reason
                  : elsewhere && h === model?.hold && (h.why ?? 'code') === 'code'
                    ? 'Nothing is lost. DunneLens goes on by itself when you enter the code below.'
                    : elsewhere && h === model?.hold
                      ? `Nothing is lost: ${h.reason}.`
                      : 'To go on without turns, turn off “Take turns with other programs”.'}
              </p>
            ))}
          </div>
          {holds.some((h) => h.state === 'paused') ? (
            <Button variant="main" loading={resume.isPending} onClick={() => resume.mutate()}>
              Resume
            </Button>
          ) : null}
        </div>
      ) : null}

      <SettingRow
        label="Length of a turn"
        htmlFor="turn-minutes-select"
        description="How long DunneLens keeps the computer before it lets the next program in. If nobody waits, it goes on. A short turn is fair to others, but each new turn loads the models again: seconds for a language model on a fast computer, up to a minute or more for the reading models on a slow disk."
        below={
          <p className="text-caption text-ink-muted max-w-2xl">
            Searches and questions ask for 2 minutes at most, so they can go sooner.{' '}
            <Link to="/help?topic=sharing-computers" className="underline font-semibold">
              How to choose
            </Link>
          </p>
        }
      >
        <Select id="turn-minutes-select" value={String(saved?.minutes ?? 5)} disabled={!enabled} onChange={(e) => void apply({ minutes: Number(e.target.value) })}>
          {MINUTES.map((m) => (
            <option key={m} value={String(m)}>
              {m} minutes{m === 5 ? ' (recommended)' : ''}
            </option>
          ))}
        </Select>
      </SettingRow>

      {local ? (
        <SettingRow
          label="Address on the language model’s computer"
          htmlFor="turnstile-address"
          description="Leave it empty in most cases: DunneLens looks on port 7790 of the computer in Settings, Language model. Enter it when DunneTurnstile uses another port, or when you reach the model through a tunnel. Another computer is always asked over https, and only on your own network."
          below={
            <div className="max-w-xl">
              <Input
                className="font-mono"
                id="turnstile-address"
                type="text"
                value={address}
                disabled={!enabled}
                placeholder={(!saved?.modelUrl && model?.service) || 'https://192.168.1.20:7790'}
                autoComplete="off"
                onChange={(e) => setAddress(e.target.value)}
                onBlur={saveAddress}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>
          }
        />
      ) : null}
      {elsewhere && (why || saved?.tokenSet || saved?.addAgain) ? (
        <SettingRow
          label="Code"
          htmlFor="turnstile-code"
          description="Another computer’s DunneTurnstile lets in only devices it knows. To add this computer, open DunneTurnstile’s page on that computer (run “dunneturnstile open” there), choose “An app” and click “Add a device”. It shows a code of 12 digits, which works once, for 10 minutes. DunneLens gets a token of its own for it, kept in your system keychain and sent only to that computer."
          below={
            <div className="max-w-xl flex flex-col gap-2 text-ui-sm text-ink">
              {saved?.addAgain && !added ? (
                <p>Since DunneTurnstile 0.2, every device is added with a code. The token that was saved here before no longer works and was removed.</p>
              ) : null}
              {why === 'outdated' ? (
                <p role="status">
                  {there} has a DunneTurnstile from before version 0.2. Update it there first; it then asks for a code. Until then DunneLens does not use that computer’s models.
                </p>
              ) : null}
              {why === 'certificate' ? (
                <p role="status">
                  {there} shows another certificate than when this computer was added, so nothing was sent to it. If its owner set DunneTurnstile up again, enter a new code. If not, something on the network may be answering in its place: ask the owner first.
                </p>
              ) : null}
              {why === 'too_many' ? <p role="status">Too many wrong codes or tokens came from this computer. Wait a minute before you try again.</p> : null}
              {added && !why ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 min-w-[12rem]">This computer was added to {there.replace(/^The /, 'the ')}.</p>
                  <Button onClick={() => void apply({ token: '' })}>Remove</Button>
                </div>
              ) : null}
              {canEnter ? (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitCode();
                  }}
                >
                  <div className="flex-1 min-w-[12rem]">
                    <Input
                      className="font-mono"
                      id="turnstile-code"
                      type="text"
                      inputMode="numeric"
                      value={code}
                      disabled={!enabled || pair.isPending}
                      placeholder="0000 0000 0000"
                      autoComplete="off"
                      aria-describedby={pair.isError ? 'turnstile-code-error' : undefined}
                      onChange={(e) => {
                        setCode(grouped(e.target.value));
                        if (pair.isError) pair.reset();
                      }}
                    />
                  </div>
                  <Button type="submit" variant="main" loading={pair.isPending} disabled={!enabled || code.replace(/\D/g, '').length !== 12}>
                    Add this computer
                  </Button>
                  {added ? <Button onClick={() => void apply({ token: '' })}>Remove</Button> : null}
                </form>
              ) : null}
              {pair.isError ? (
                <p id="turnstile-code-error" role="alert" className="font-semibold">
                  {pair.error.message}
                </p>
              ) : null}
              {tokenElsewhere ? (
                <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
                  <p className="flex-1 min-w-[12rem]">
                    This computer was added to {hostOf(saved?.tokenUrl)}, so its token is not sent to {hostOf(model?.service)}.
                  </p>
                  <Button onClick={() => void apply({ token: '' })}>Remove</Button>
                </div>
              ) : null}
            </div>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
