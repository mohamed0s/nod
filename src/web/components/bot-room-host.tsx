import { lazy, Suspense, useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import type { Bot } from '../lib/bots';
import { openRoomDialog } from '../lib/bot-rooms';
import { lucideIcon } from '../ui/core-icons';
import { Button } from '../ui/ui';

const RoomDialog = lazy(() => import('./bot-room').then((m) => ({ default: m.RoomDialog })));

const RoomIcon = lucideIcon(Users);

export function NewRoomButton() {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="New room"
      title="New room"
      onClick={() => openRoomDialog()}
    >
      <RoomIcon size={16} aria-hidden="true" />
    </Button>
  );
}

export function RoomDialogHost({ bots, onCreated }: { bots: Bot[]; onCreated(room: Bot): void }) {
  const [open, setOpen] = useState<{ id?: string }>();
  useEffect(() => {
    const show = (event: Event) =>
      setOpen({ id: (event as CustomEvent<string | null>).detail ?? undefined });
    window.addEventListener('nod:room', show);
    return () => window.removeEventListener('nod:room', show);
  }, []);
  return open ? (
    <Suspense fallback={null}>
      <RoomDialog
        key={open.id ?? 'new'}
        room={bots.find(({ id }) => id === open.id)}
        bots={bots}
        onCreated={onCreated}
        onClose={() => setOpen(undefined)}
      />
    </Suspense>
  ) : null;
}
