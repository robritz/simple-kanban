import "server-only";
import { sql } from "./db";
import {
  COLUMNS,
  emptyBoard,
  find,
  isStack,
  moveIntoStack,
  moveItem,
  settle,
  stackOf,
  stackOnto,
  type Board,
  type ColumnId,
  type Item,
  type Stack,
  type Ticket,
  type TicketInput,
} from "./board";

type TicketRow = {
  id: string;
  title: string;
  description: string | null;
  due_date: string | null;
  column: ColumnId;
  position: number;
  stack_id: string | null;
};
type StackRow = { id: string; name: string; column: ColumnId; position: number };

/** Every unarchived Ticket and every Stack, grouped by Column in Position order. */
export async function getBoard(): Promise<Board> {
  const [ticketRows, stackRows] = (await Promise.all([
    sql`
      SELECT id, title, description, to_char(due_date, 'YYYY-MM-DD') AS due_date, "column", position, stack_id
      FROM tickets
      WHERE archived_at IS NULL
      ORDER BY position, created_at DESC
    `,
    sql`SELECT id, name, "column", position FROM stacks ORDER BY position, created_at DESC`,
  ])) as [TicketRow[], StackRow[]];

  const stacks = new Map<string, Stack & { position: number; column: ColumnId }>(
    stackRows.map((r) => [r.id, { id: r.id, name: r.name, tickets: [], position: r.position, column: r.column }]),
  );
  const placed: { column: ColumnId; position: number; item: Item }[] = [];
  for (const r of ticketRows) {
    const ticket: Ticket = { id: r.id, title: r.title, description: r.description, dueDate: r.due_date };
    const stack = r.stack_id ? stacks.get(r.stack_id) : undefined;
    if (stack) stack.tickets.push(ticket);
    else placed.push({ column: r.column, position: r.position, item: ticket });
  }
  for (const { position, column, ...stack } of stacks.values()) placed.push({ column, position, item: stack });

  const board = emptyBoard();
  // Stable sort keeps the query's created_at tie-break among equal Positions.
  for (const p of placed.sort((a, b) => a.position - b.position)) board[p.column].push(p.item);
  return settle(board);
}

/** Write the Positions, Columns and Stack membership of every changed Column. */
async function save(before: Board, after: Board): Promise<void> {
  const changed = COLUMNS.map((c) => c.id).filter((c) => JSON.stringify(before[c]) !== JSON.stringify(after[c]));

  const stacks = { ids: [] as string[], names: [] as string[], columns: [] as string[], positions: [] as number[] };
  const tickets = { ids: [] as string[], columns: [] as string[], positions: [] as number[], stacks: [] as (string | null)[] };
  for (const column of changed) {
    after[column].forEach((item, i) => {
      if (!isStack(item)) {
        tickets.ids.push(item.id);
        tickets.columns.push(column);
        tickets.positions.push(i);
        tickets.stacks.push(null);
        return;
      }
      stacks.ids.push(item.id);
      stacks.names.push(item.name);
      stacks.columns.push(column);
      stacks.positions.push(i);
      item.tickets.forEach((t, j) => {
        tickets.ids.push(t.id);
        tickets.columns.push(column);
        tickets.positions.push(j);
        tickets.stacks.push(item.id);
      });
    });
  }

  const stackIds = (b: Board) => new Set(COLUMNS.flatMap((c) => b[c.id].filter(isStack).map((s) => s.id)));
  const kept = stackIds(after);
  const gone = [...stackIds(before)].filter((id) => !kept.has(id));

  await sql.transaction([
    sql`
      INSERT INTO stacks (id, name, "column", position)
      SELECT v.id, v.name, v.col::ticket_column, v.pos
      FROM unnest(${stacks.ids}::uuid[], ${stacks.names}::text[], ${stacks.columns}::text[], ${stacks.positions}::int[])
        AS v(id, name, col, pos)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, "column" = excluded."column", position = excluded.position
    `,
    sql`
      UPDATE tickets AS t
      SET "column" = v.col::ticket_column, position = v.pos, stack_id = v.stack
      FROM unnest(${tickets.ids}::uuid[], ${tickets.columns}::text[], ${tickets.positions}::int[], ${tickets.stacks}::uuid[])
        AS v(id, col, pos, stack)
      WHERE t.id = v.id
    `,
    sql`DELETE FROM stacks WHERE id = ANY(${gone}::uuid[])`,
  ]);
}

/** Apply `op` to the stored Board, settle it, and save. False when `op` found nothing to do. */
async function apply(op: (board: Board) => Board): Promise<boolean> {
  const before = await getBoard();
  const moved = op(before);
  if (moved === before) return false;
  await save(before, settle(moved));
  return true;
}

/** New Tickets take the top Position in To-do. */
export async function createTicket(input: TicketInput): Promise<void> {
  await sql.transaction([
    sql`UPDATE tickets SET position = position + 1 WHERE "column" = 'todo' AND stack_id IS NULL AND archived_at IS NULL`,
    sql`UPDATE stacks SET position = position + 1 WHERE "column" = 'todo'`,
    sql`INSERT INTO tickets (title, description, due_date, "column", position)
        VALUES (${input.title}, ${input.description}, ${input.dueDate}, 'todo', 0)`,
  ]);
}

export async function updateTicket(id: string, input: TicketInput): Promise<boolean> {
  const rows = await sql`
    UPDATE tickets SET title = ${input.title}, description = ${input.description}, due_date = ${input.dueDate}
    WHERE id = ${id} AND archived_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

/** Move a Ticket or Stack to `toColumn` at `toIndex`, outside any Stack. */
export function moveTo(id: string, toColumn: ColumnId, toIndex: number): Promise<boolean> {
  return apply((b) => moveItem(b, id, toColumn, toIndex));
}

/** Move a Ticket into Stack `stackId` at `toIndex` within it. */
export function moveToStack(id: string, stackId: string, toIndex: number): Promise<boolean> {
  return apply((b) => moveIntoStack(b, id, stackId, toIndex));
}

/**
 * Drop a Ticket onto another Ticket or Stack: see `stackOnto`. Without `create`,
 * only joining an existing Stack is allowed.
 */
export function dropOnto(id: string, targetId: string, create: { id: string; name: string } | null): Promise<boolean> {
  return apply((b) => {
    const target = find(b, targetId);
    const joining = target !== null && (isStack(target) || stackOf(b, targetId) !== null);
    return create || joining ? stackOnto(b, id, targetId, create ?? { id: "", name: "" }) : b;
  });
}

export async function renameStack(id: string, name: string): Promise<boolean> {
  const rows = await sql`UPDATE stacks SET name = ${name} WHERE id = ${id} RETURNING id`;
  return rows.length > 0;
}

/** Archive every Ticket in Complete; its Stacks go with them. */
export async function archiveComplete(): Promise<void> {
  await sql.transaction([
    sql`UPDATE tickets SET archived_at = now() WHERE "column" = 'complete' AND archived_at IS NULL`,
    sql`DELETE FROM stacks WHERE "column" = 'complete'`,
  ]);
}
