import type { MouseEvent } from 'react';
import { useI18n } from './i18n';
import { useUpdate } from './update';
import { Modal, formatBytes } from './ui';

/**
 * Global prompt shown the moment the updater reports a new version. The toast
 * is not enough here: downloading has to be a decision the user makes, and a
 * toast disappears before that decision can be taken.
 */
export function UpdateDialog() {
  const { t } = useI18n();
  const { state, dialogOpen, closeDialog, download, cancelDownload, install } = useUpdate();
  const update = state.update;

  if (!update || !dialogOpen) return null;

  const checking = state.status === 'checking';
  const downloading = state.status === 'downloading';
  const downloaded = state.status === 'downloaded';
  const progress = state.progress?.percent ?? 0;
  const transferred = state.progress?.transferred ?? 0;
  const total = state.progress?.total || update.size;

  // GitHub's atom feed delivers release notes as rendered HTML, so long as it
  // has any markup it is shown as rich text; Markdown notes stay plain.
  const notesHtml = update.notes && /<[a-z][^>]*>/i.test(update.notes) ? update.notes : null;

  const openNoteLink = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(anchor.href)) void window.osmaRef.app.openExternal(anchor.href);
  };

  const handleDownload = async () => {
    const ok = await download();
    if (ok && state.mode === 'manual') closeDialog();
  };

  return (
    <Modal
      title={t(downloaded ? 'Update ready to install' : 'Update available')}
      onClose={closeDialog}
      footer={
        downloaded ? (
          <>
            <button type="button" className="ghost" onClick={closeDialog}>
              {t('Later')}
            </button>
            <button type="button" className="primary" onClick={() => void install()}>
              {t('Restart to install')}
            </button>
          </>
        ) : downloading ? (
          <button type="button" className="ghost" onClick={closeDialog}>
            {t('Later')}
          </button>
        ) : (
          <>
            <button type="button" className="ghost" onClick={closeDialog}>
              {t('Later')}
            </button>
            <button
              type="button"
              className="primary"
              disabled={checking}
              onClick={() => void handleDownload()}
            >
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
          <button
            type="button"
            className="ghost small danger"
            onClick={() => void cancelDownload()}
          >
            {t('Stop')}
          </button>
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
