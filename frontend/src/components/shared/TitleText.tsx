import React from 'react';
import { inlineLeaves, type Leaf } from '../../lib/inlineLeaves';
import { plainMath } from '../../lib/titleText';
import { MathRenderer } from '../reader/MathRenderer';

function leafNode(leaf: Leaf): React.ReactNode {
  let node: React.ReactNode = leaf.text;
  if (leaf.kind === 'math') {
    // KaTeX's output is hidden from screen readers, so the formula carries its plain form.
    node = (
      <span role="img" aria-label={plainMath(leaf.text)}>
        <MathRenderer latex={leaf.text} />
      </span>
    );
  } else if (leaf.kind === 'code') node = <code>{leaf.text}</code>;
  for (const mark of [...leaf.marks].reverse()) node = React.createElement(mark, null, node);
  return node;
}

/**
 * A chapter title with its italics, bold and formulas shown (the stored title is Markdown).
 * Same leaves as the Reader's text, with two differences: a link shows only its words, because
 * titles sit inside buttons and links, and a formula always stays on the line.
 * For <option>, tooltips and labels use plainTitle (lib/titleText.ts).
 */
export function TitleText({ title }: { title: string }) {
  return (
    <>
      {inlineLeaves(title).map((leaf, i) => (
        <React.Fragment key={i}>{leafNode(leaf)}</React.Fragment>
      ))}
    </>
  );
}
