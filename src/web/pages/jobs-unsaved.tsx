import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertDialog, Button, DialogContent, DialogTitle } from '../ui/ui';
import { guardNavigation } from '../lib/navigation';
import { isSettingsPage } from '../lib/settings-sections';

type Mark = (id: string, unsaved: boolean) => void;
export const UnsavedJobs = createContext<Mark>(() => {});

export function useUnsaved(id: string, unsaved: boolean) {
  const mark = useContext(UnsavedJobs);
  useEffect(() => {
    if (!unsaved) return;
    mark(id, true);
    return () => mark(id, false);
  }, [mark, id, unsaved]);
}

export function useUnsavedJobs() {
  const [ids, setIds] = useState<readonly string[]>([]);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const current = useRef(ids);
  current.current = ids;
  const left = useRef(false);
  const mark = useCallback<Mark>(
    (id, unsaved) =>
      setIds((before) => [...before.filter((entry) => entry !== id), ...(unsaved ? [id] : [])]),
    [],
  );
  const mayLeave = useCallback((proceed: () => void) => {
    if (left.current || !current.current.length) return true;
    setLeave(() => proceed);
    return false;
  }, []);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (current.current.length) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    const stop = guardNavigation((path, proceed) => {
      const page = path.split(/[?#]/, 1)[0]!;
      return !page || page === '/jobs' || isSettingsPage(page) || mayLeave(proceed);
    });
    return () => {
      window.removeEventListener('beforeunload', unload);
      stop();
    };
  }, [mayLeave]);
  return {
    ids,
    mark,
    leaving: (action: () => void) => {
      if (mayLeave(action)) action();
    },
    dialog: (
      <AlertDialog open={leave !== null} onOpenChange={(open) => !open && setLeave(null)}>
        <DialogContent>
          <DialogTitle>Leave without saving?</DialogTitle>
          <p className="field-hint">Your changes on the Jobs page haven’t been saved.</p>
          <div className="dialog-actions">
            <Button variant="ghost" onClick={() => setLeave(null)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                left.current = true;
                setLeave(null);
                leave?.();
              }}
            >
              Leave
            </Button>
          </div>
        </DialogContent>
      </AlertDialog>
    ),
  };
}
