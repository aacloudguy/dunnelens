import { Suspense, lazy, useEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Help's text is large: it loads when first opened (App.tsx fetches it at idle as well).
const HelpRoute = lazy(() => import('../../routes/HelpRoute'));

/**
 * Help on the start page. Until the reading models are installed the app shows
 * only the start page, with no router, so Help gets its own in-memory one. A
 * link inside Help to another screen (Settings, the Library…) can't open that
 * screen yet: it returns to the setup steps instead, where those choices live.
 */
export function StartHelp({ onClose }: { onClose: () => void }) {
  return (
    <MemoryRouter initialEntries={['/help']}>
      <Routes>
        <Route path="/help" element={<Suspense fallback={null}><HelpRoute /></Suspense>} />
        <Route path="*" element={<LeaveHelp onClose={onClose} />} />
      </Routes>
    </MemoryRouter>
  );
}

function LeaveHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    onClose();
  }, [onClose]);
  return null;
}
