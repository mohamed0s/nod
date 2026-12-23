import type { PoolClient } from 'pg';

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
