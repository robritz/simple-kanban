export const COLUMNS = [
  { id: "todo", label: "To-do" },
  { id: "in_progress", label: "In progress" },
  { id: "blocked", label: "Blocked" },
  { id: "complete", label: "Complete" },
] as const;

export type ColumnId = (typeof COLUMNS)[number]["id"];

export const DESCRIPTION_MAX = 280;

export type Ticket = {
  id: string;
  title: string;
  /** Absent on Tickets; distinguishes them from Stacks. */
  tickets?: never;
  description: string | null;
  /** ISO date, YYYY-MM-DD */
  dueDate: string | null;
};

/** Two or more Tickets bundled within one Column, top first. */
export type Stack = { id: string; name: string; tickets: Ticket[] };

/** What occupies a Position in a Column. */
export type Item = Ticket | Stack;

/** Items in each Column, top Position first. */
export type Board = Record<ColumnId, Item[]>;

export const STACK_NAME_MAX = 60;

export function emptyBoard(): Board {
  return { todo: [], in_progress: [], blocked: [], complete: [] };
}

export function isColumnId(value: unknown): value is ColumnId {
  return COLUMNS.some((c) => c.id === value);
}

export function isStack(item: Item): item is Stack {
  return item.tickets !== undefined;
}

/** Every Ticket in a Column, Stacks flattened in place. */
export function ticketsIn(items: Item[]): Ticket[] {
  return items.flatMap((item) => (isStack(item) ? item.tickets : [item]));
}

/**
 * Where an Item or Ticket is: `index` is its Position in `column`; for a Ticket in a
 * Stack, `index` is the Stack's Position and `member` the Ticket's index within it.
 */
export type Location = { column: ColumnId; index: number; member?: number };

export function locate(board: Board, id: string): Location | null {
  for (const { id: column } of COLUMNS) {
    for (const [index, item] of board[column].entries()) {
      if (item.id === id) return { column, index };
      if (isStack(item)) {
        const member = item.tickets.findIndex((t) => t.id === id);
        if (member !== -1) return { column, index, member };
      }
    }
  }
  return null;
}

/** The Item or Ticket with `id`, wherever it is. */
export function find(board: Board, id: string): Item | null {
  const at = locate(board, id);
  if (!at) return null;
  const item = board[at.column][at.index];
  return at.member === undefined ? item : (item as Stack).tickets[at.member];
}

/** The Stack holding Ticket `id`, if any. */
export function stackOf(board: Board, id: string): Stack | null {
  const at = locate(board, id);
  return at?.member === undefined ? null : (board[at.column][at.index] as Stack);
}

/** A copy of `board` with `id` taken out, and what was taken. */
function take(board: Board, id: string): [Board, Item] | null {
  const at = locate(board, id);
  if (!at) return null;
  const items = [...board[at.column]];
  let taken: Item;
  if (at.member === undefined) {
    [taken] = items.splice(at.index, 1);
  } else {
    const stack = items[at.index] as Stack;
    const tickets = [...stack.tickets];
    [taken] = tickets.splice(at.member, 1);
    items[at.index] = { ...stack, tickets };
  }
  return [{ ...board, [at.column]: items }, taken];
}

const clamp = (index: number, length: number) => Math.max(0, Math.min(index, length));

/**
 * Move a Ticket or Stack to `toColumn` at `toIndex` (clamped), outside any Stack.
 * `toIndex` is its final index in the destination Column. Returns a new Board; the
 * input is untouched. Like every operation here, it does not dissolve Stacks: see `settle`.
 */
export function moveItem(board: Board, id: string, toColumn: ColumnId, toIndex: number): Board {
  const taken = take(board, id);
  if (!taken) return board;
  const [next, item] = taken;
  const dest = [...next[toColumn]];
  dest.splice(clamp(toIndex, dest.length), 0, item);
  return { ...next, [toColumn]: dest };
}

/** Move Ticket `id` into Stack `stackId` at `toIndex` (clamped) within it. */
export function moveIntoStack(board: Board, id: string, stackId: string, toIndex: number): Board {
  const item = find(board, id);
  if (!item || isStack(item) || !find(board, stackId)) return board;
  const [next] = take(board, id)!;
  const at = locate(next, stackId)!;
  const items = [...next[at.column]];
  const stack = items[at.index] as Stack;
  const tickets = [...stack.tickets];
  tickets.splice(clamp(toIndex, tickets.length), 0, item);
  items[at.index] = { ...stack, tickets };
  return { ...next, [at.column]: items };
}

/**
 * Drop Ticket `id` onto `targetId`. Onto a loose Ticket, it creates Stack `create`
 * at the target's Position; onto a Stack or a Ticket in one, it joins that Stack.
 * Either way the dropped Ticket goes on top.
 */
export function stackOnto(board: Board, id: string, targetId: string, create: { id: string; name: string }): Board {
  const item = find(board, id);
  const target = find(board, targetId);
  if (!item || !target || isStack(item) || id === targetId) return board;
  const stack = isStack(target) ? target : stackOf(board, targetId);
  if (stack) return moveIntoStack(board, id, stack.id, 0);

  const [next] = take(board, id)!;
  const at = locate(next, targetId)!;
  const items = [...next[at.column]];
  items[at.index] = { id: create.id, name: create.name, tickets: [item, target as Ticket] };
  return { ...next, [at.column]: items };
}

export function renameStack(board: Board, id: string, name: string): Board {
  const at = locate(board, id);
  if (!at || at.member !== undefined || !isStack(board[at.column][at.index])) return board;
  const items = [...board[at.column]];
  items[at.index] = { ...(items[at.index] as Stack), name };
  return { ...board, [at.column]: items };
}

/** Dissolve Stacks left with one Ticket (it takes the Stack's Position) and drop empty ones. */
export function settle(board: Board): Board {
  const next = { ...board };
  for (const { id: column } of COLUMNS) {
    if (!board[column].some((item) => isStack(item) && item.tickets.length < 2)) continue;
    next[column] = board[column].flatMap((item) => (isStack(item) && item.tickets.length < 2 ? item.tickets : [item]));
  }
  return next;
}

/** The earliest due date among a Stack's Tickets. */
export function earliestDue(stack: Stack): string | null {
  return stack.tickets.reduce<string | null>(
    (min, t) => (t.dueDate !== null && (min === null || t.dueDate < min) ? t.dueDate : min),
    null,
  );
}

export function validateStackName(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) return { ok: false, error: "Name is required." };
  if (name.length > STACK_NAME_MAX) return { ok: false, error: `Name must be at most ${STACK_NAME_MAX} characters.` };
  return { ok: true, value: name };
}

export type TicketInput = { title: string; description: string | null; dueDate: string | null };

export type ValidationResult = { ok: true; value: TicketInput } | { ok: false; error: string };

export function validateTicketInput(raw: {
  title?: unknown;
  description?: unknown;
  dueDate?: unknown;
}): ValidationResult {
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!title) return { ok: false, error: "Title is required." };

  const descriptionRaw = typeof raw.description === "string" ? raw.description.trim() : "";
  if (descriptionRaw.length > DESCRIPTION_MAX)
    return { ok: false, error: `Description must be at most ${DESCRIPTION_MAX} characters.` };

  const dueRaw = typeof raw.dueDate === "string" ? raw.dueDate.trim() : "";
  if (dueRaw && !isValidDate(dueRaw)) return { ok: false, error: "Due date must be a valid date." };

  return {
    ok: true,
    value: { title, description: descriptionRaw || null, dueDate: dueRaw || null },
  };
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
