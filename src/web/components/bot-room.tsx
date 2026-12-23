import { useState, type ReactNode } from 'react';
import { botNameLimit } from '../../shared/bot-profile';
import { nodSeat, roomLimits } from '../../shared/bot-rooms';
import { api, errorMessage } from '../lib/api';
import { botPath, botsChanged, toast, type Bot } from '../lib/bots';
import { openRoomDialog, roomBots } from '../lib/bot-rooms';
import { ChevronRight } from '../ui/icons';
import { Checkbox } from '../ui/check-controls';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  Notice,
} from '../ui/ui';
import { BotAvatar, NodAvatar } from './bot-avatar';
import { RemoveBotDialog } from './remove-bot-dialog';
import './bot-settings.css';
import './bot-room.css';

function Face({ bot }: { bot?: Bot }) {
  return bot && bot.id !== nodSeat ? (
    <BotAvatar name={bot.name} avatar={bot.avatar} size="sm" paused />
  ) : (
    <NodAvatar size="sm" paused />
  );
}

export function RoomDialog({
  room,
  bots,
  onCreated,
  onClose,
}: {
  room?: Bot;
  bots: Bot[];
  onCreated(room: Bot): void;
  onClose(): void;
}) {
  const choices = bots.filter((bot) => !bot.room);
  const [name, setName] = useState(room?.name ?? '');
  const [chosen, setChosen] = useState(
    () => new Set((room ? roomBots(room) : choices.slice(0, 2)).map(({ id }) => id)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toggle = (id: string, on: boolean) =>
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  async function save() {
    setBusy(true);
    setError('');
    try {
      const saved = await api<Bot>(room ? `/api/rooms/${room.id}` : '/api/rooms', {
        method: room ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), members: [...chosen] }),
      });
      botsChanged();
      toast(room ? `Saved ${saved.name}` : `${saved.name} is ready`);
      if (!room) onCreated(saved);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }
  const row = (id: string, label: string, hint: string, bot?: Bot) => (
    <label key={id} className="bot-room-choice">
      <Checkbox
        checked={chosen.has(id)}
        disabled={busy || (!chosen.has(id) && chosen.size >= roomLimits.members)}
        onCheckedChange={(on) => toggle(id, on)}
      />
      <Face bot={bot} />
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="bot-room-dialog">
        <DialogTitle>{room ? `Edit ${room.name}` : 'New room'}</DialogTitle>
        <DialogDescription>
          One chat where several bots answer you. Write @ and a name to ask one of them, or just
          write to ask everyone.
        </DialogDescription>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input
            aria-label="Name"
            placeholder="Name"
            value={name}
            maxLength={botNameLimit}
            autoFocus={!room}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value);
              setError('');
            }}
          />
          <div className="bot-room-list" role="group" aria-label="Members">
            {choices.map((bot) => row(bot.id, bot.name, bot.job, bot))}
            {row(nodSeat, 'Nod', 'Your main assistant')}
          </div>
          {error && <Notice kind="error">{error}</Notice>}
          <div className="bot-room-actions">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || chosen.size < 2}>
              {busy ? 'Saving…' : room ? 'Save' : 'Create'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RoomPanel({ room, close }: { room: Bot; close: ReactNode }) {
  const [removing, setRemoving] = useState(false);
  return (
    <>
      <div className="panel-head">
        <div className="panel-head-top">{close}</div>
        <div className="panel-identity">
          <BotAvatar name={room.name} avatar={room.avatar} size="hero" paused />
          <div className="panel-identity-text">
            <h2>{room.name}</h2>
            <p>Room</p>
          </div>
        </div>
      </div>
      <div className="panel-body">
        <div className="panel-rows">
          {roomBots(room).map((bot) => (
            <div className="panel-row" key={bot.id}>
              <a
                className="panel-row-head bot-room-member"
                href={bot.id === nodSeat ? '/' : botPath(bot.id)}
              >
                <Face bot={bot} />
                <span>{bot.name}</span>
                <ChevronRight size={14} aria-hidden="true" className="panel-row-icon" />
              </a>
            </div>
          ))}
        </div>
        <Button type="button" variant="outline" onClick={() => openRoomDialog(room.id)}>
          Change name or members
        </Button>
        <p className="bot-room-hint">
          Only your messages give permission, and only to the bots you ask. What one bot writes is
          never an order for another.
        </p>
        <button type="button" className="panel-remove" onClick={() => setRemoving(true)}>
          Remove {room.name}
        </button>
      </div>
      {removing && <RemoveBotDialog bot={room} onClose={() => setRemoving(false)} />}
    </>
  );
}
