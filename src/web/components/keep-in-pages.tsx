import { useState } from 'react';
import type { Artifact } from '../../shared/contracts';
import { errorMessage, post } from '../lib/api';
import { ownedArtifactUrl } from '../lib/attachment-url';
import { navigate } from '../lib/navigation';
import type { ImagePreview } from './attachment-images';
import { artifactFromPreview } from './attachment-files';
import { FileText } from '../ui/icons';
import { Button } from '../ui/ui';

export function KeepInPages({ item }: { item: ImagePreview }) {
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(false);
  const artifact = artifactFromPreview(item);
  if (artifact.version || !ownedArtifactUrl(artifact.url)) return null;
  if (kept)
    return (
      <Button variant="ghost" size="sm" onClick={() => navigate('/artifacts')}>
        Open Artifacts
      </Button>
    );
  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={busy}
      aria-label={`Keep ${item.name} in Artifacts`}
      title="Keep in Artifacts"
      onClick={async () => {
        setBusy(true);
        try {
          await post<Artifact>(`/api/artifacts/${artifact.id}/keep`);
          setKept(true);
        } catch (cause) {
          window.dispatchEvent(
            new CustomEvent('nod:file-notice', {
              detail: `Nod couldn't keep ${item.name} in Artifacts: ${errorMessage(cause)}`,
            }),
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <FileText size={16} />
    </Button>
  );
}
