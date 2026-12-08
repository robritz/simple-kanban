"use client";

import { createContext, useContext, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type ClientRect,
  type Collision,
  type CollisionDetection,
  type DroppableContainer,
  type UniqueIdentifier,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  COLUMNS,
  STACK_NAME_MAX,
  earliestDue,
  find,
  isColumnId,
  isStack,
  locate,
  moveIntoStack,
  moveItem,
  renameStack,
  settle,
  stackOf,
  stackOnto,
  ticketsIn,
  validateStackName,
  type Board,
  type ColumnId,
  type Item,
  type Stack,
  type Ticket,
} from "@/lib/board";
import {
  archiveCompleteAction,
  createTicketAction,
  dropOntoAction,
  moveAction,
  moveToStackAction,
  renameStackAction,
  updateTicketAction,
  type ActionResult,
} from "./actions";
import { linkify } from "@/lib/linkify";
import { TicketForm } from "./ticket-form";
import { logoutAction } from "./login/actions";

/** Which Ticket is open for inline editing: "new" for the draft at the top of To-do. */
type Editing = "new" | string | null;

/** A Stack just made by a drop, shown on the Board until it is named or the drop is undone. */
type Naming = { stackId: string; ticketId: string; targetId: string; original: Board };

/** What a droppable is, carried in its dnd-kit data. */
type DropData =
  | { kind: "column" }
  | { kind: "item"; column: ColumnId; stack?: true; open?: boolean }
  | { kind: "member"; stackId: string };

/** Where a Ticket can sit: loose in a Column, or inside one of its Stacks. */
type Container = { column: ColumnId; stackId: string | null };

/** Board-wide UI state the Columns, Stacks and cards share. */
type Ui = {
  editing: Editing;
  onOpen: (t: Ticket) => void;
  onDone: () => void;
  combineTarget: string | null;
  expanded: Set<string>;
  toggle: (stackId: string) => void;
  locked: boolean;
  naming: string | null;
  onName: (name: string) => Promise<ActionResult>;
  onNameCancel: () => void;
  onRename: (stackId: string, name: string) => Promise<ActionResult>;
};
const UiContext = createContext<Ui>(null!);

/** While a drop would make or join a Stack, cards hold still so the target stays put. */
const holdStill: SortingStrategy = () => null;

/** What @dnd-kit/sortable adds to a sortable's data. */
type SortableData = { sortable?: { containerId: UniqueIdentifier; index: number; items: UniqueIdentifier[] } };

/**
 * The `over` that lands the dragged item directly above or below `target`. Sortable
 * moves by index (the dragged item takes `over`'s index), so in the same list that
 * is the neighbour on the far side when the target is beyond the dragged item.
 */
function beside(active: Active, target: DroppableContainer, where: "above" | "below"): Collision[] {
  const t = (target.data.current as SortableData).sortable;
  const a = (active.data.current as SortableData | undefined)?.sortable;
  if (!t) return [{ id: target.id }];
  const sameList = a !== undefined && a.containerId === t.containerId;
  const after = where === "below" ? 1 : 0;
  const index = sameList && a.index < t.index ? t.index - 1 + after : t.index + after;
  const id = t.items[index];
  if (id !== undefined) return [{ id }];
  // Below the last loose card of another Column: the Column itself, meaning its end.
  const data = target.data.current as DropData;
  if (!sameList && data.kind === "item") return [{ id: data.column }];
  return [{ id: target.id }];
}

/** In a gap between `cards`: above the first card below the pointer, else below the last. */
function inGap(active: Active, cards: DroppableContainer[], rects: Map<UniqueIdentifier, ClientRect>, y: number) {
  const sorted = cards.filter((c) => rects.has(c.id)).sort((a, b) => rects.get(a.id)!.top - rects.get(b.id)!.top);
  if (sorted.length === 0) return null;
  const next = sorted.find((c) => rects.get(c.id)!.top > y);
  return next ? beside(active, next, "above") : beside(active, sorted[sorted.length - 1], "below");
}

/**
 * Pointer zones decide the drop. Over the middle half of a Ticket or collapsed Stack,
 * it is the drop target (making or joining a Stack); over its top or bottom quarter,
 * the dragged item goes above or below it. Elsewhere the top and bottom halves decide.
 * The smallest droppable under the pointer wins, so a Ticket inside an open Stack
 * beats the Stack and the Column. Stacks never land inside Stacks. From the keyboard
 * there is no pointer, so the nearest card wins.
 */
const collide: CollisionDetection = (args) => {
  const { active, droppableRects: rects, pointerCoordinates: point } = args;
  const dragged = active.data.current as DropData | undefined;
  const draggingStack = dragged?.kind === "item" && dragged.stack === true;
  const containers = args.droppableContainers.filter(
    (c) => !(draggingStack && (c.data.current as DropData).kind === "member"),
  );
  const scoped = { ...args, droppableContainers: containers };
  const hits = pointerWithin(scoped);
  if (!point || hits.length === 0) return closestCorners(scoped);

  const area = (id: UniqueIdentifier) => {
    const r = rects.get(id);
    return r ? r.width * r.height : Infinity;
  };
  const hitId = hits.sort((a, b) => area(a.id) - area(b.id))[0].id;
  if (hitId === active.id) return [{ id: hitId }];
  const hit = containers.find((c) => c.id === hitId)!;
  const data = hit.data.current as DropData;
  const rect = rects.get(hitId)!;

  if (data.kind === "column") {
    const cards = containers.filter((c) => {
      const d = c.data.current as DropData;
      return d.kind === "item" && d.column === hitId;
    });
    return inGap(active, cards, rects, point.y) ?? [{ id: hitId }];
  }

  if (data.kind === "item" && data.open) {
    // An open Stack: its header puts the item above it; between its Tickets, among them.
    const members = containers.filter((c) => {
      const d = c.data.current as DropData;
      return d.kind === "member" && d.stackId === hitId;
    });
    const firstTop = Math.min(...members.map((m) => rects.get(m.id)?.top ?? Infinity));
    if (point.y < firstTop) return beside(active, hit, "above");
    return inGap(active, members, rects, point.y) ?? beside(active, hit, "below");
  }

  const f = (point.y - rect.top) / rect.height;
  const droppable = !draggingStack && data.kind === "item";
  if (droppable && f > 0.25 && f < 0.75) return [{ id: hitId }];
  return beside(active, hit, f < 0.5 ? "above" : "below");
};

const EXPANDED_KEY = "simple-kanban:expanded-stacks";

/** Which Stacks are open, remembered per browser. Stacks start collapsed. */
function useExpanded(): [Set<string>, (id: string) => void] {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      setExpanded(new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]")));
    } catch {}
  }, []);
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  return [expanded, toggle];
}

export function BoardView({ initial }: { initial: Board }) {
  const router = useRouter();
  const [board, setBoard] = useState(initial);
  const [dragStart, setDragStart] = useState<Board | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [combineTarget, setCombineTarget] = useState<string | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [expanded, toggle] = useExpanded();
  const [editing, setEditing] = useState<Editing>(null);
  const [archiving, startArchive] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Adopt fresh server data, except mid-drag or while a new Stack awaits its name.
  useEffect(() => {
    if (!activeId && !naming) setBoard(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function containerOf(b: Board, id: string): Container | null {
    if (isColumnId(id)) return { column: id, stackId: null };
    const at = locate(b, id);
    if (!at) return null;
    return { column: at.column, stackId: at.member === undefined ? null : b[at.column][at.index].id };
  }

  /** `overId`'s index within container `c`; a Column itself means its end. */
  function indexIn(b: Board, overId: string, c: Container): number {
    if (isColumnId(overId)) return b[c.column].length;
    const at = locate(b, overId)!;
    return at.member ?? at.index;
  }

  function place(b: Board, id: string, c: Container, index: number): Board {
    return c.stackId ? moveIntoStack(b, id, c.stackId, index) : moveItem(b, id, c.column, index);
  }

  /**
   * The Ticket or collapsed Stack the dragged Ticket would be dropped onto: the pointer
   * (or, from the keyboard, the dragged card's centre) is over the middle half of it.
   */
  function combineTargetOf({ active, over, activatorEvent, delta }: DragMoveEvent): string | null {
    if (!over || over.id === active.id) return null;
    if ((active.data.current as DropData).kind === "item" && (active.data.current as { stack?: true }).stack) return null;
    if ((over.data.current as DropData | undefined)?.kind !== "item") return null;
    const target = find(board, String(over.id));
    if (!target || (isStack(target) && expanded.has(target.id))) return null;

    let y: number;
    if ("clientY" in activatorEvent) y = (activatorEvent as PointerEvent).clientY + delta.y;
    else {
      const r = active.rect.current.translated;
      if (!r) return null;
      y = r.top + r.height / 2;
    }
    const { top, height } = over.rect;
    return y > top + height / 4 && y < top + (height * 3) / 4 ? target.id : null;
  }

  function persist(result: Promise<ActionResult>, original: Board) {
    result.then((r) => {
      if (!r.ok) {
        setError(r.error);
        setBoard(original);
        router.refresh();
      }
    });
  }

  function onDragStart({ active }: DragStartEvent) {
    setActiveId(String(active.id));
    setDragStart(board);
  }

  function onDragMove(event: DragMoveEvent) {
    setCombineTarget(combineTargetOf(event));
  }

  // Moves between containers happen live while dragging so the card shows where it will land.
  function onDragOver(event: DragOverEvent) {
    const combine = combineTargetOf(event);
    setCombineTarget(combine);
    const { active, over } = event;
    if (!over || combine) return;
    const id = String(active.id);
    const from = containerOf(board, id);
    const to = containerOf(board, String(over.id));
    if (!from || !to || (from.column === to.column && from.stackId === to.stackId)) return;
    setBoard(place(board, id, to, indexIn(board, String(over.id), to)));
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    const id = String(active.id);
    const original = dragStart;
    const combine = combineTargetOf(event);
    setActiveId(null);
    setDragStart(null);
    setCombineTarget(null);
    if (!over || !original) {
      if (original) setBoard(original);
      return;
    }

    if (combine) {
      if (isStack(find(board, combine)!) || stackOf(board, combine)) {
        setBoard(settle(stackOnto(board, id, combine, { id: "", name: "" })));
        persist(dropOntoAction(id, combine), original);
      } else {
        const stackId = crypto.randomUUID();
        setBoard(settle(stackOnto(board, id, combine, { id: stackId, name: "" })));
        setNaming({ stackId, ticketId: id, targetId: combine, original });
      }
      return;
    }

    const to = containerOf(board, String(over.id));
    if (!to) return;
    const index = isColumnId(String(over.id)) ? board[to.column].length - 1 : indexIn(board, String(over.id), to);
    const next = settle(place(board, id, to, index));
    setBoard(next);
    if (JSON.stringify(next) === JSON.stringify(original)) return;

    const at = locate(next, id)!;
    persist(
      at.member === undefined
        ? moveAction(id, at.column, at.index)
        : moveToStackAction(id, next[at.column][at.index].id, at.member),
      original,
    );
  }

  function onDragCancel() {
    if (dragStart) setBoard(dragStart);
    setActiveId(null);
    setDragStart(null);
    setCombineTarget(null);
  }

  async function onName(raw: string): Promise<ActionResult> {
    if (!naming) return { ok: true };
    const name = validateStackName(raw);
    if (!name.ok) return name;
    const result = await dropOntoAction(naming.ticketId, naming.targetId, { id: naming.stackId, name: name.value });
    if (result.ok) {
      setBoard((b) => renameStack(b, naming.stackId, name.value));
      setNaming(null);
    }
    return result;
  }

  function onNameCancel() {
    if (naming) setBoard(naming.original);
    setNaming(null);
  }

  async function onRename(stackId: string, raw: string): Promise<ActionResult> {
    const name = validateStackName(raw);
    if (!name.ok) return name;
    const result = await renameStackAction(stackId, name.value);
    if (result.ok) setBoard((b) => renameStack(b, stackId, name.value));
    return result;
  }

  function archive() {
    const count = ticketsIn(board.complete).length;
    if (!confirm(`Archive ${count} ticket${count === 1 ? "" : "s"} in Complete?`)) return;
    startArchive(async () => {
      setBoard((b) => ({ ...b, complete: [] }));
      const result = await archiveCompleteAction();
      if (!result.ok) setError(result.error);
    });
  }

  const ui: Ui = {
    editing,
    onOpen: (ticket) => setEditing(ticket.id),
    onDone: () => setEditing(null),
    combineTarget,
    expanded,
    toggle,
    locked: naming !== null,
    naming: naming?.stackId ?? null,
    onName,
    onNameCancel,
    onRename,
  };
  const activeItem = activeId ? find(board, activeId) : null;
  const activeColumn = activeId ? (locate(board, activeId)?.column ?? "todo") : "todo";

  return (
    <main>
      <h1 className="visually-hidden">Simple Kanban</h1>

      {error && (
        <p className="error banner" role="alert">
          {error} <button onClick={() => setError(null)}>Dismiss</button>
        </p>
      )}

      <UiContext.Provider value={ui}>
        <DndContext
          id="board"
          sensors={sensors}
          collisionDetection={collide}
          onDragStart={onDragStart}
          onDragMove={onDragMove}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
        >
          <div className="board">
            {COLUMNS.map((col) => (
              <Column
                key={col.id}
                id={col.id}
                label={col.label}
                items={board[col.id]}
                action={
                  col.id === "todo" ? (
                    <button className="icon" aria-label="Add ticket" title="Add ticket" onClick={() => setEditing("new")}>
                      <PlusIcon />
                    </button>
                  ) : col.id === "complete" ? (
                    <button
                      className="icon"
                      aria-label="Archive Complete tickets"
                      title="Archive Complete tickets"
                      onClick={archive}
                      disabled={archiving || board.complete.length === 0}
                    >
                      <ArchiveIcon />
                    </button>
                  ) : null
                }
              />
            ))}
          </div>
          <DragOverlay>
            {activeItem ? (
              isStack(activeItem) ? (
                <StackPreview stack={activeItem} column={activeColumn} />
              ) : (
                <Card ticket={activeItem} column={activeColumn} overlay />
              )
            ) : null}
          </DragOverlay>
        </DndContext>
      </UiContext.Provider>

      <footer className="page-footer">
        <form action={logoutAction}>
          <button type="submit" className="text">
            Log out
          </button>
        </form>
      </footer>
    </main>
  );
}

function Column({ id, label, items, action }: { id: ColumnId; label: string; items: Item[]; action: React.ReactNode }) {
  const { editing, onDone, combineTarget } = useContext(UiContext);
  const { setNodeRef, isOver } = useDroppable({ id, data: { kind: "column" } satisfies DropData });
  return (
    <section className="column" aria-label={label}>
      <header>
        <h2>
          {label} <span className="count">{ticketsIn(items).length}</span>
        </h2>
        {action}
      </header>
      <SortableContext
        items={items.filter((i) => i.id !== editing).map((i) => i.id)}
        strategy={combineTarget ? holdStill : verticalListSortingStrategy}
      >
        <ol ref={setNodeRef} className={`cards${isOver ? " over" : ""}`}>
          {id === "todo" && editing === "new" && (
            <li>
              <TicketForm onSubmit={createTicketAction} onDone={onDone} />
            </li>
          )}
          {items.map((item) =>
            isStack(item) ? (
              <SortableStack key={item.id} stack={item} column={id} />
            ) : (
              <TicketEntry key={item.id} ticket={item} column={id} data={{ kind: "item", column: id }} />
            ),
          )}
        </ol>
      </SortableContext>
    </section>
  );
}

/** A Ticket in a Column or open Stack: its card, or its edit form. */
function TicketEntry({ ticket, column, data }: { ticket: Ticket; column: ColumnId; data: DropData }) {
  const { editing, onDone } = useContext(UiContext);
  return ticket.id === editing ? (
    <li>
      <TicketForm ticket={ticket} onSubmit={(form) => updateTicketAction(ticket.id, form)} onDone={onDone} />
    </li>
  ) : (
    <SortableCard ticket={ticket} column={column} data={data} />
  );
}

function SortableCard({ ticket, column, data }: { ticket: Ticket; column: ColumnId; data: DropData }) {
  const { onOpen, combineTarget, locked } = useContext(UiContext);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: ticket.id,
    data,
    disabled: locked,
  });
  const classes = [isDragging && "placeholder", combineTarget === ticket.id && "stack-target"].filter(Boolean);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={classes.join(" ") || undefined}
      {...attributes}
      {...listeners}
      onClick={() => onOpen(ticket)}
      onKeyDown={(e) => {
        listeners?.onKeyDown?.(e);
        if (e.key === "Enter" && !e.defaultPrevented) onOpen(ticket);
      }}
    >
      <Card ticket={ticket} column={column} />
    </li>
  );
}

/**
 * A Stack in its Column. Collapsed, the whole Stack is the drag handle and a click
 * opens it; open, the header is the handle and each Ticket drags on its own.
 */
function SortableStack({ stack, column }: { stack: Stack; column: ColumnId }) {
  const { editing, expanded, toggle, combineTarget, locked } = useContext(UiContext);
  const open = expanded.has(stack.id);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stack.id,
    data: { kind: "item", column, stack: true, open } satisfies DropData,
    disabled: locked,
  });
  const handle = { ref: setActivatorNodeRef, ...attributes, ...listeners };
  const classes = [isDragging && "placeholder", combineTarget === stack.id && "stack-target"].filter(Boolean);
  const member: DropData = { kind: "member", stackId: stack.id };

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={classes.join(" ") || undefined}>
      {open ? (
        <div className="stack open">
          <StackHeader stack={stack} column={column} handle={handle} />
          <SortableContext
            items={stack.tickets.filter((t) => t.id !== editing).map((t) => t.id)}
            strategy={combineTarget ? holdStill : verticalListSortingStrategy}
          >
            <ol className="cards stack-cards">
              {stack.tickets.map((t) => (
                <TicketEntry key={t.id} ticket={t} column={column} data={member} />
              ))}
            </ol>
          </SortableContext>
        </div>
      ) : (
        <div
          className="stack"
          {...handle}
          onClick={() => toggle(stack.id)}
          onKeyDown={(e) => {
            listeners?.onKeyDown?.(e);
            if (e.key === "Enter" && !e.defaultPrevented) toggle(stack.id);
          }}
        >
          <StackHeader stack={stack} column={column} />
          <div className="stack-top">
            <Card ticket={stack.tickets[0]} column={column} />
          </div>
        </div>
      )}
    </li>
  );
}

function StackPreview({ stack, column }: { stack: Stack; column: ColumnId }) {
  return (
    <div className="stack overlay">
      <StackHeader stack={stack} column={column} />
      <div className="stack-top">
        <Card ticket={stack.tickets[0]} column={column} />
      </div>
    </div>
  );
}

/** Name, Ticket count and earliest due date. The name is entered here for a new Stack, and clicked to rename. */
function StackHeader({ stack, column, handle }: { stack: Stack; column: ColumnId; handle?: object }) {
  const { expanded, toggle, naming, onName, onNameCancel, onRename } = useContext(UiContext);
  const [renaming, setRenaming] = useState(false);
  const open = expanded.has(stack.id);
  const due = earliestDue(stack);
  const now = useToday();
  const overdue = now !== null && column !== "complete" && due !== null && due < now;
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  return (
    <header className="stack-header" {...handle}>
      <button
        className="icon"
        aria-label={open ? "Collapse stack" : "Expand stack"}
        aria-expanded={open}
        onClick={stop(() => toggle(stack.id))}
      >
        <ChevronIcon open={open} />
      </button>
      {naming === stack.id ? (
        <StackNameForm initial="" onSubmit={onName} onSaved={() => {}} onCancel={onNameCancel} />
      ) : renaming ? (
        <StackNameForm
          initial={stack.name}
          onSubmit={(name) => onRename(stack.id, name)}
          onSaved={() => setRenaming(false)}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <>
          <button className="text stack-name" title="Rename stack" onClick={stop(() => setRenaming(true))}>
            {stack.name}
          </button>
          <span className="count">{stack.tickets.length}</span>
          {due && (
            <time dateTime={due} className={overdue ? "due overdue" : "due"}>
              {overdue ? "Overdue · " : "Due "}
              {formatDate(due)}
            </time>
          )}
        </>
      )}
    </header>
  );
}

/** Inline name field. Enter saves, Escape cancels; keys and clicks stay out of drag handling. */
function StackNameForm({
  initial,
  onSubmit,
  onSaved,
  onCancel,
}: {
  initial: string;
  onSubmit: (name: string) => Promise<ActionResult>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="stack-name-form"
      aria-label="Stack name"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      action={(form) =>
        startTransition(async () => {
          const result = await onSubmit(String(form.get("name") ?? ""));
          if (result.ok) onSaved();
          else setError(result.error);
        })
      }
    >
      <input
        name="name"
        aria-label="Stack name"
        placeholder="Stack name"
        required
        autoFocus
        maxLength={STACK_NAME_MAX}
        defaultValue={initial}
      />
      <button type="button" className="text" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="primary" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={open ? "M3 6l5 5 5-5" : "M6 3l5 5-5 5"} stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1v14M1 8h14" stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

function ArchiveIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1 2h14v3H1zM2 5v9h12V5M6 8h4" stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

function Card({ ticket, column, overlay }: { ticket: Ticket; column: ColumnId; overlay?: boolean }) {
  const now = useToday();
  const overdue = now !== null && column !== "complete" && ticket.dueDate !== null && ticket.dueDate < now;
  return (
    <article className={`card${overlay ? " overlay" : ""}`}>
      <h3>
        <Linkified text={ticket.title} />
      </h3>
      {ticket.description && (
        <p>
          <Linkified text={ticket.description} />
        </p>
      )}
      {ticket.dueDate && (
        <time dateTime={ticket.dueDate} className={overdue ? "due overdue" : "due"}>
          {overdue ? "Overdue · " : "Due "}{formatDate(ticket.dueDate)}
        </time>
      )}
    </article>
  );
}

/**
 * Text with URLs rendered as links. Links open in a new tab and stop the
 * pointer/click/key events that would otherwise drag or open the card.
 */
function Linkified({ text }: { text: string }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return linkify(text).map((s, i) =>
    s.type === "text" ? (
      s.text
    ) : (
      <a
        key={i}
        href={s.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={stop}
        onPointerDown={stop}
        onKeyDown={stop}
      >
        {s.text}
      </a>
    ),
  );
}

/** Local date, resolved after mount so server and client render the same markup. */
function useToday(): string | null {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => setValue(today()), []);
  return value;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
