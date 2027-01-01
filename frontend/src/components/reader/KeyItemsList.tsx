/**
 * "Key terms and figures" under a Lens chapter: what the original marks, quoted from the original.
 * It stands outside the Lens Reading's article, because none of it is derived text.
 */
import { Button } from '../ui';
import { ChevronRight } from '../ui/icons';
import { useKeyItems, type KeyItem } from '../../hooks/useKeyItems';
import { renderInlineText } from './CanonicalBlock';

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Items one sentence names together are shown over that sentence once. */
function bySentence(items: KeyItem[]) {
  const groups: { quote: string; chunkId: string; names: string[] }[] = [];
  for (const item of items) {
    const same = groups.find((g) => g.quote === item.quote && g.chunkId === item.chunkId);
    if (same) same.names.push(item.text);
    else groups.push({ quote: item.quote, chunkId: item.chunkId, names: [item.text] });
  }
  return groups;
}

function Items({ label, items, onOpen }: { label: string; items: KeyItem[]; onOpen: (chunkId: string) => void }) {
  if (items.length === 0) return null;
  return (
    <>
      <h4>{label}</h4>
      <ul>
        {bySentence(items).map((g) => (
          <li key={`${g.chunkId}:${g.names[0]}`}>
            <p className="key-items-name">{g.names.join('; ')}</p>
            <blockquote>{renderInlineText(g.quote)}</blockquote>
            <Button variant="quiet" size="sm" aria-label={`Show in the original: ${g.names.join('; ')}`} onClick={() => onOpen(g.chunkId)}>
              Show in the original
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

export function KeyItemsList({ smartChapterId, onOpen }: { smartChapterId: string; onOpen: (chunkId: string) => void }) {
  const items = useKeyItems(smartChapterId);
  if (!items || items.terms.length + items.figures.length === 0) return null;
  const { terms, figures } = items;
  const missing = [...terms, ...figures].filter((i) => !i.found).length;
  const rest = terms.length + figures.length - missing;
  const counts = [terms.length > 0 && count(terms.length, 'term'), figures.length > 0 && count(figures.length, 'figure'),
    missing > 0 && `${missing} not found in this chapter`].filter(Boolean).join(', ');
  return (
    <details className="key-items">
      <summary>
        <ChevronRight aria-hidden="true" className="key-items-mark" />
        <span><strong>Key terms and figures</strong> <span className="key-items-counts">{counts}</span></span>
      </summary>
      <p className="key-items-about">
        From the original, in its own words: terms and figures it sets in bold, and a measured figure from passages
        without a bold one. “Not found” means a search of this chapter for the same words or number found nothing.
        The chapter may say it another way.
      </p>
      {missing > 0 && (
        <section aria-label="Not found in this chapter">
          <h3>Not found in this chapter ({missing})</h3>
          <Items label="Terms" items={terms.filter((i) => !i.found)} onOpen={onOpen} />
          <Items label="Figures" items={figures.filter((i) => !i.found)} onOpen={onOpen} />
        </section>
      )}
      {rest > 0 && (
        <section aria-label="Other key terms and figures">
          <h3>{missing > 0 ? 'Others' : 'All'} ({rest})</h3>
          <Items label="Terms" items={terms.filter((i) => i.found)} onOpen={onOpen} />
          <Items label="Figures" items={figures.filter((i) => i.found)} onOpen={onOpen} />
        </section>
      )}
    </details>
  );
}
