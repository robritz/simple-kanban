# Simple Kanban

A single, barebones kanban board for tracking personal work through four fixed stages.

## Language

**Board**:
The one surface showing every unarchived Ticket, laid out in four Columns.
_Avoid_: Project, workspace

**Column**:
One of four fixed stages a Ticket can be in: **To-do**, **In progress**, **Blocked**, **Complete**. Columns cannot be added, renamed or removed.
_Avoid_: Status, lane, category, list

**Complete**:
The final Column. The only Column whose Tickets can be archived.
_Avoid_: Completed, Done

**Ticket**:
A unit of work with a title (required), a short description (optional, at most 280 characters) and a due date (optional, date only). Shown on the Board as a card.
_Avoid_: Card (except when talking about its visual form), task, item, issue

**Position**:
The place of a Ticket or Stack within its Column, top to bottom. New Tickets take the top Position in To-do.
_Avoid_: Order, rank, priority

**Move**:
Dragging a Ticket or a whole Stack to any Column, in either direction, at a chosen Position — or to a new Position within the same Column.
_Avoid_: Promote, advance

**Stack**:
Two or more Tickets bundled together within one Column, created by dropping one Ticket onto another. A Stack has a required name, given when it is created, and occupies a single Position in its Column; its Tickets keep their own order, top first. A Stack is visual bundling only; each Ticket keeps its own title, description and due date. A Stack cannot contain another Stack, and it always sits in a single Column: a Ticket moved to a different Column leaves its Stack. A Stack left with one Ticket dissolves, leaving that Ticket at the Stack's Position; its name is not kept. Archiving archives a Stack's Tickets and the Stack is gone.
_Avoid_: Group, bundle, epic

**Archive**:
Removing every Ticket in Complete from the Board in one action. Archived Tickets are kept but not shown anywhere. Archive is not deletion.
_Avoid_: Delete, clear, purge
