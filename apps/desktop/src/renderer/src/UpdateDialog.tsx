import { useEffect, useState, type MouseEvent } from 'react';
import { useI18n } from './i18n';
import { Modal, formatBytes } from './ui';

interface AvailableUpdate {
  version: string;
  notes: string | null;
}

/**
 * Global prompt shown the moment the updater reports a new version. The toast
 * is not enough here: downloading has to be a decision the user makes, and a
 * toast disappears before that decision can be taken.
 */
export function UpdateDialog() {
  const { t } = useI18n();
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [open, setOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [progress, setProgress] = useState(0);
  const [transferred, setTransferred] = useState(0);
  const [total, setTotal] = useState(0);

  useEffect(
    () =>
      window.osmaRef.app.onEvent((event) => {
        if (event.type === 'update_available') {
          setUpdate({ version: event.version, notes: event.notes });
          setDownloading(false);
          setDownloaded(false);
          setProgress(0);
          setTransferred(0);
          setTotal(0);
          setOpen(true);
        } else if (event.type === 'update_progress') {
          setDownloading(true);
          setProgress(event.percent);
          setTransferred(event.transferred);
          setTotal(event.total);
        } else if (event.type === 'update_downloaded') {
          setDownloading(false);
          setDownloaded(true);
          setProgress(100);
        } else if (event.type === 'update_error') {
          // The message itself is surfaced by ToastProvider.
          setDownloading(false);
        }
      }),
    [],
  );

  const startDownload = async () => {
    setDownloading(true);
    setProgress(0);
    try {
      await window.osmaRef.app.downloadUpdate();
    } catch {
      setDownloading(false);
    }
  };

  if (!update || !open) return null;

  const close = () => setOpen(false);

  // GitHub's atom feed delivers release notes as rendered HTML, so long as it
  // has any markup it is shown as rich text; Markdown notes stay plain.
  const notesHtml = update.notes && /<[a-z][^>]*>/i.test(update.notes) ? update.notes : null;

  const openNoteLink = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(anchor.href)) void window.osmaRef.app.openExternal(anchor.href);
  };

  return (
    <Modal
      title={t(downloaded ? 'Update ready to install' : 'Update available')}
      onClose={close}
      footer={
        downloaded ? (
          <button
            type="button"
            className="primary"
            onClick={() => void window.osmaRef.app.installUpdate()}
          >
            {t('Restart to install')}
          </button>
        ) : downloading ? (
          <button type="button" className="ghost" onClick={close}>
            {t('Later')}
          </button>
        ) : (
          <>
            <button type="button" className="ghost" onClick={close}>
              {t('Later')}
            </button>
            <button type="button" className="primary" onClick={() => void startDownload()}>
              {t('Download')}
            </button>
          </>
        )
      }
    >
      <div className="update-offer">
        <span className="update-offer-version">{`v${update.version}`}</span>
        {total > 0 && (downloading || downloaded) ? (
          <span className="update-offer-size">
            {downloading ? `${formatBytes(transferred)} / ${formatBytes(total)}` : formatBytes(total)}
          </span>
        ) : null}
      </div>
      {downloading ? (
        <div className="update-progress">
          <span>{`${Math.round(progress)}%`}</span>
          <div className="update-progress-track">
            <div className="update-progress-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      ) : null}
      {update.notes ? (
        notesHtml ? (
          <div
            className="update-notes rich"
            onClick={openNoteLink}
            dangerouslySetInnerHTML={{ __html: notesHtml }}
          />
        ) : (
          <pre className="update-notes">{update.notes}</pre>
        )
      ) : null}
    </Modal>
  );
}
