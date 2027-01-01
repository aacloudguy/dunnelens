import { useRef, useState } from 'react';
import { ImportTray } from '@/components/ui/icons';
import { Button, type ButtonProps } from '../ui';
import { bundleAccept, importBundle } from '../../lib/bundles';
import { toast } from '../../store/useToastStore';

/**
 * Reader companion: opens a .dunnelens file from the system picker (Files, iCloud Drive, AirDrop;
 * on Android Downloads, Drive or USB storage) and adds the book
 * to this device. The picker is the system one (an <input type="file">), so no permissions are needed.
 */
export function OpenBundleButton({ label = 'Add a book', ...props }: Omit<ButtonProps, 'onClick' | 'loading'> & { label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={bundleAccept()}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true);
          try {
            const title = await importBundle(file);
            toast.success(`Added ${title}.`);
          } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not open that file.');
          } finally {
            setBusy(false);
          }
        }}
      />
      <Button icon={ImportTray} loading={busy} onClick={() => input.current?.click()} {...props}>
        {/* The band hides this label visually on a phone; it stays the button's name. */}
        <span className="shell-band-label">{label}</span>
      </Button>
    </>
  );
}
