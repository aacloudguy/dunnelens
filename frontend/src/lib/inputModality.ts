/**
 * Input modality (DunneCorp UI standard section 11): <html data-input="touch|pointer"> follows the
 * last input used, so touch layouts get 44 px targets (styles/ui.css) on iPad, touch laptops and
 * Chromebooks. A coarse primary pointer starts as touch. Keyboard use does not change the value.
 */
export function initInputModality(root: HTMLElement = document.documentElement): () => void {
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  root.setAttribute('data-input', coarse ? 'touch' : 'pointer');
  const onPointer = (e: PointerEvent) => {
    const next = e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'pointer';
    if (root.getAttribute('data-input') !== next) root.setAttribute('data-input', next);
  };
  window.addEventListener('pointerdown', onPointer, { capture: true, passive: true });
  return () => window.removeEventListener('pointerdown', onPointer, { capture: true });
}
