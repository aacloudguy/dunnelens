import { useCallback, useState } from 'react';
import { exportBundle } from '../lib/bundles';
import { toast } from '../store/useToastStore';
import { getShellInfo } from '../lib/shell';

export const SEND_TO_DEVICE_HINT =
  'Saves a .dunnelens file. Open it on your tablet or phone: AirDrop or iCloud Drive for iPad and iPhone; Quick Share, a cloud drive or USB for Android.';

/**
 * Desktop: saves the book as a .dunnelens file for the DunneLens reader on a tablet or phone (iOS,
 * Android); on macOS the shell then offers the share picker (AirDrop). Used by the Book page's
 * Share and export menu.
 */
export function useSendToDevice(bookId: string) {
  const [busy, setBusy] = useState(false);
  const send = useCallback(async () => {
    setBusy(true);
    try {
      const name = await exportBundle(bookId);
      // On macOS the shell opens the share picker with the file (desktop.rs, offer_saved_file).
      toast.success(
        getShellInfo().platform === 'macos'
          ? `Saved ${name} to Downloads. Choose AirDrop to send it to your iPad or iPhone.`
          : `Saved ${name} to Downloads. Send it to your tablet or phone with Quick Share, a cloud drive or USB.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not make the bundle.');
    } finally {
      setBusy(false);
    }
  }, [bookId]);
  return { send, busy };
}
