export const turnRoomSql = (turn: string) => `COALESCE(${turn}.bot_room_id,${turn}.bot_id)`;

export const openRoomSql = (id: string, owner: string) =>
  `EXISTS (SELECT 1 FROM bot_rooms br WHERE br.id=${id} AND br.owner_id=${owner} AND br.archived_at IS NULL)`;

export const chatLabelSql = (id: string, owner: string) =>
  `COALESCE((SELECT cb.name FROM bots cb WHERE cb.id=${id} AND cb.owner_id=${owner}),(SELECT br.name FROM bot_rooms br WHERE br.id=${id} AND br.owner_id=${owner}),'Nod')`;
