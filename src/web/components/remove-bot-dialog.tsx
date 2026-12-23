import { useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { botsChanged, toast, type Bot } from '../lib/bots';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Notice } from '../ui/ui';

async function removeBot({ id, room }: Bot) {
  await api(`/api/${room ? 'rooms' : 'bots'}/${id}`, { method: 'DELETE' });
  botsChanged();
}

export function RemoveBotDialog({ bot, onClose }: { bot: Bot; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await removeBot(bot);
      toast(`Removed ${bot.name}`);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="delete-plan-dialog">
        <DialogTitle>Remove {bot.name}?</DialogTitle>
        <DialogDescription>
          {bot.room
            ? 'Stops its work and removes the chat. Its bots stay.'
            : `Stops its chat and work, and deletes its schedules. Its files and the notes it saved stay${bot.memory && bot.memory !== 'shared' ? ', and only you can read those notes' : ''}.`}
        </DialogDescription>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="delete-plan-actions">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
            {busy ? 'Removing…' : 'Remove'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
