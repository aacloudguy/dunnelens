import { useDossierPendingSources } from '../../hooks/useDossierPendingSources';
import React, { useState } from 'react';
import { Modal } from '../shared/Modal';
import { ImportDropzone } from '../import/ImportDropzone';
import { useAttachSource } from '../../hooks/useAttachSource';
import { FileUp, Globe, Clipboard, AlertCircle, FileText } from '@/components/ui/icons';
import { Button, Field, Input, Segmented, Textarea } from '../ui';

export interface AttachSourceModalProps {
  open: boolean;
  onClose: (reason?: 'esc' | 'backdrop' | 'action') => void;
  dossierId: string;
  onSuccessToast?: (message: string) => void;
}

type TabType = 'file' | 'web' | 'paste';

export function AttachSourceModal({
  open,
  onClose,
  dossierId,
  onSuccessToast,
}: AttachSourceModalProps) {
  const [activeTab, setActiveTab] = useState<TabType>('file');

  // File tab state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileTitle, setFileTitle] = useState('');
  const [fileAuthor, setFileAuthor] = useState('');

  // Web tab state
  const [webUrl, setWebUrl] = useState('');
  const [webTitle, setWebTitle] = useState('');
  const [webAuthor, setWebAuthor] = useState('');

  // Paste tab state
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteAuthor, setPasteAuthor] = useState('');
  const [pasteText, setPasteText] = useState('');

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const attachSourceMutation = useAttachSource(dossierId);
  // With a Lens Reading already made, the new source waits for the reader's choice (DossierSourcesNotice).
  const { data: lensLink } = useDossierPendingSources(dossierId);

  const resetForm = () => {
    setSelectedFile(null);
    setFileTitle('');
    setFileAuthor('');
    setWebUrl('');
    setWebTitle('');
    setWebAuthor('');
    setPasteTitle('');
    setPasteAuthor('');
    setPasteText('');
    setErrorMessage(null);
  };

  const handleClose = (reason: 'esc' | 'backdrop' | 'action' = 'action') => {
    resetForm();
    onClose(reason);
  };

  const handleSuccess = () => {
    handleClose('action');
    if (onSuccessToast) {
      onSuccessToast(
        lensLink?.lensBookId
          ? 'Source added. When it is ready, a notice on the book page and here offers to add it to the Lens Reading.'
          : 'Source added. It is being processed in the background.',
      );
    }
  };

  const handleFileDrop = (files: File[]) => {
    if (files.length > 0) {
      const f = files[0];
      setSelectedFile(f);
      setFileTitle('');
      setErrorMessage(null);
    }
  };

  const submitFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage('Choose a file to add.');
      return;
    }
    setErrorMessage(null);
    try {
      await attachSourceMutation.mutateAsync({
        sourceType: 'file',
        file: selectedFile,
        title: fileTitle.trim() || undefined,
        author: fileAuthor.trim() || undefined,
      });
      handleSuccess();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to attach file');
    }
  };

  const submitWeb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webUrl.trim()) {
      setErrorMessage('Enter the web page address.');
      return;
    }
    setErrorMessage(null);
    try {
      await attachSourceMutation.mutateAsync({
        sourceType: 'web',
        url: webUrl.trim(),
        title: webTitle.trim() || undefined,
        author: webAuthor.trim() || undefined,
      });
      handleSuccess();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to attach web source');
    }
  };

  const submitPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteTitle.trim()) {
      setErrorMessage('Enter a title for the pasted text.');
      return;
    }
    if (pasteText.trim().length < 200) {
      setErrorMessage('Paste at least 200 characters of text.');
      return;
    }
    setErrorMessage(null);
    try {
      await attachSourceMutation.mutateAsync({
        sourceType: 'paste',
        title: pasteTitle.trim(),
        author: pasteAuthor.trim() || undefined,
        text: pasteText.trim(),
      });
      handleSuccess();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to attach pasted content');
    }
  };

  const isPending = attachSourceMutation.isPending;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Add a source to this dossier"
      description="Add a file, a web page or pasted text. Its original text is kept word for word."
      size="md"
    >
      <div className="space-y-4 pt-1">
        {/* Tab Navigation */}
        <Segmented
          label="Source type"
          value={activeTab}
          onChange={(tab) => {
            setActiveTab(tab);
            setErrorMessage(null);
          }}
          options={[
            { value: 'file', label: 'File', icon: FileUp },
            { value: 'web', label: 'Web', icon: Globe },
            { value: 'paste', label: 'Paste', icon: Clipboard },
          ]}
        />

        {/* Error message */}
        {errorMessage && (
          <div role="alert" className="p-3 text-caption rounded-md bg-err/10 border border-err/30 text-err flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* ── FILE TAB ── */}
        {activeTab === 'file' && (
          <form onSubmit={submitFile} className="space-y-4">
            <ImportDropzone
              onFiles={handleFileDrop}
              accept=".pdf,.epub,.docx,.rtf,.txt,.md"
              multiple={false}
              disabled={isPending}
              compact={Boolean(selectedFile)}
              hint="PDF · EPUB · DOCX · RTF · TXT · MD"
            />

            {selectedFile && (
              <div className="p-3 rounded-lg border border-line bg-surface flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-ink-muted shrink-0" />
                  <span className="text-caption font-medium text-ink truncate">{selectedFile.name}</span>
                  <span className="text-caption text-ink-muted shrink-0">
                    ({(selectedFile.size / 1024).toFixed(0)} KB)
                  </span>
                </div>
                <Button variant="quiet" size="sm" className="ms-2 shrink-0" disabled={isPending} onClick={() => setSelectedFile(null)}>
                  Change
                </Button>
              </div>
            )}

            {selectedFile && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="Title (optional)">
                  <Input
                    size="sm"
                    type="text"
                    value={fileTitle}
                    onChange={(e) => setFileTitle(e.target.value)}
                    placeholder={/\.epub$/i.test(selectedFile.name) ? 'Blank: the e-book’s own title' : 'Blank: the file’s name'}
                    disabled={isPending}
                  />
                </Field>
                <Field label="Author (optional)">
                  <Input
                    size="sm"
                    type="text"
                    value={fileAuthor}
                    onChange={(e) => setFileAuthor(e.target.value)}
                    placeholder="Author name"
                    disabled={isPending}
                  />
                </Field>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="quiet" disabled={isPending} onClick={() => handleClose('action')}>
                Cancel
              </Button>
              <Button type="submit" variant="main" loading={isPending} disabled={!selectedFile}>
                Add file
              </Button>
            </div>
          </form>
        )}

        {/* ── WEB TAB ── */}
        {activeTab === 'web' && (
          <form onSubmit={submitWeb} className="space-y-4">
            <Field label={<>Web address <span className="text-err" aria-hidden="true">*</span></>}>
              <Input
                size="sm"
                type="url"
                required
                value={webUrl}
                onChange={(e) => setWebUrl(e.target.value)}
                placeholder="https://example.org/article"
                disabled={isPending}
              />
            </Field>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Title (optional)">
                <Input
                  size="sm"
                  type="text"
                  value={webTitle}
                  onChange={(e) => setWebTitle(e.target.value)}
                  placeholder="Leave blank to use the page title"
                  disabled={isPending}
                />
              </Field>
              <Field label="Author (optional)">
                <Input
                  size="sm"
                  type="text"
                  value={webAuthor}
                  onChange={(e) => setWebAuthor(e.target.value)}
                  placeholder="Author or publication"
                  disabled={isPending}
                />
              </Field>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="quiet" disabled={isPending} onClick={() => handleClose('action')}>
                Cancel
              </Button>
              <Button type="submit" variant="main" loading={isPending} disabled={!webUrl.trim()}>
                Fetch and add
              </Button>
            </div>
          </form>
        )}

        {/* ── PASTE TAB ── */}
        {activeTab === 'paste' && (
          <form onSubmit={submitPaste} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label={<>Title <span className="text-err" aria-hidden="true">*</span></>}>
                <Input
                  size="sm"
                  type="text"
                  required
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="For example, Interview notes"
                  disabled={isPending}
                />
              </Field>
              <Field label="Author (optional)">
                <Input
                  size="sm"
                  type="text"
                  value={pasteAuthor}
                  onChange={(e) => setPasteAuthor(e.target.value)}
                  placeholder="Author name"
                  disabled={isPending}
                />
              </Field>
            </div>

            <Field
              label={<>Text content <span className="text-err" aria-hidden="true">*</span></>}
              hint={`${pasteText.trim().length} of at least 200 characters`}
            >
              <Textarea
                required
                rows={6}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste the text here (at least 200 characters)…"
                disabled={isPending}
              />
            </Field>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="quiet" disabled={isPending} onClick={() => handleClose('action')}>
                Cancel
              </Button>
              <Button type="submit" variant="main" loading={isPending} disabled={!pasteTitle.trim() || pasteText.trim().length < 200}>
                Add pasted text
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
