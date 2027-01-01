import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Clock, Loader2 } from '@/components/ui/icons';
import { useModelActivity } from '../../hooks/useModelActivity';
import { useResumeTurns } from '../../hooks/useSettings';
import { Button } from '../ui';

const ICON = { working: Loader2, done: CheckCircle2, failed: AlertCircle, waiting: Clock };

/**
 * The language model at work, on every page and for every feature that asks it: where it runs,
 * what it is doing and for how long, and what still waits. In the sidebar's footer, or in the top
 * band while the sidebar is hidden. Opens the book, else the language model's settings. Stopped by
 * the owner of a shared computer, or for want of its token, it opens Sharing computers, where both
 * are put right. Renders nothing when there is nothing to say.
 */
export function ModelActivity({ place }: { place: 'sidebar' | 'strip' | 'band' }) {
  const text = useModelActivity();
  const resume = useResumeTurns();
  if (!text) return null;

  const Icon = ICON[text.tone];
  const spin = text.tone === 'working' ? ' motion-safe:animate-spin' : '';
  const sharing = text.paused || text.stopped;
  const to = sharing ? '/settings/sharing' : text.bookId ? `/book/${encodeURIComponent(text.bookId)}` : '/settings/language-model';
  const full = [text.title, text.task, ...text.notes].filter(Boolean).join('. ');
  const label = `${full}. ${sharing ? 'Open the settings for sharing computers' : text.bookId ? 'Open the book' : 'Open the language model settings'}`;

  if (place === 'band') {
    return (
      <Link to={to} className="shell-band-activity" data-tone={text.tone} aria-label={label} title={full}>
        <Icon className={spin.trim() || undefined} aria-hidden="true" />
        <span>{text.title}</span>
      </Link>
    );
  }

  const tone = text.tone === 'failed' ? 'err' : text.tone === 'done' ? 'ok' : undefined;
  const notice = (
    <Link to={to} className="shell-queue" data-model-activity={text.tone} aria-label={label} title={place === 'sidebar' ? full : undefined}>
      {place === 'strip' ? (
        <span className="shell-queue-row" data-tone={tone}>
          <Icon className={`shell-queue-icon${spin}`} aria-hidden="true" />
        </span>
      ) : null}
      <span className="shell-queue-body">
        <span className="shell-queue-row" data-tone={tone}>
          <Icon className={`shell-queue-icon${spin}`} aria-hidden="true" />
          <span className="shell-queue-title" data-wrap={text.tone === 'waiting' ? '' : undefined}>{text.title}</span>
        </span>
        {text.task ? <span className="shell-queue-meta" data-wrap="">{text.task}</span> : null}
        {text.notes.length > 0 ? <span className="shell-queue-meta" data-wrap="">{text.notes.join(' · ')}</span> : null}
      </span>
    </Link>
  );
  if (text.enterCode && place === 'sidebar') {
    return (
      <>
        {notice}
        <Link to={to} className="block px-5 pb-2 text-caption font-semibold underline">{text.enterCode}</Link>
      </>
    );
  }
  if (!text.paused || place === 'strip') return notice;
  return (
    <>
      {notice}
      <div className="px-2 pb-2">
        <Button size="sm" className="w-full" loading={resume.isPending} onClick={() => resume.mutate()}>Resume</Button>
      </div>
    </>
  );
}
