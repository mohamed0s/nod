import { posix } from 'node:path';
import type { PoolClient } from 'pg';

export function turnFile(turn: { threadId: string; workspaceDir?: string }, path: string) {
  const root = `/workspace/${turn.threadId}`;
  const file = posix.resolve(turn.workspaceDir ?? root, path);
  if (path.includes('\0') || path.includes('\\') || !file.startsWith(`${root}/`)) return undefined;
  return posix.relative(root, file);
}

export async function markTurnChanged(
  client: Pick<PoolClient, 'query'>,
  ownerId: string,
  turnId: string,
) {
  await client.query(
    'UPDATE turns SET outside_action_at=COALESCE(outside_action_at,now()) WHERE id=$1 AND owner_id=$2',
    [turnId, ownerId],
  );
}
