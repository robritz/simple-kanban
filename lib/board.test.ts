import { describe, expect, it } from "vitest";
import {
  earliestDue,
  emptyBoard,
  isStack,
  moveIntoStack,
  moveItem,
  renameStack,
  settle,
  stackOnto,
  validateStackName,
  validateTicketInput,
  type Board,
  type Item,
  type Ticket,
} from "./board";

const t = (id: string): Ticket => ({ id, title: id, description: null, dueDate: null });
const s = (id: string, ...tickets: string[]): Item => ({ id, name: id, tickets: tickets.map(t) });
/** Ticket ids per Column; a Stack shows as `{ [stackId]: memberIds }`. */
const ids = (board: Board) =>
  Object.fromEntries(
    Object.entries(board).map(([k, v]) => [k, v.map((x) => (isStack(x) ? { [x.id]: x.tickets.map((m) => m.id) } : x.id))]),
  );

function board(layout: Partial<Record<keyof Board, (string | Item)[]>>): Board {
  const b = emptyBoard();
  for (const [col, list] of Object.entries(layout)) b[col as keyof Board] = list!.map((x) => (typeof x === "string" ? t(x) : x));
  return b;
}

describe("moveItem", () => {
  it("moves a Ticket to another Column at a chosen Position", () => {
    const b = board({ todo: ["a", "b"], blocked: ["x", "y"] });
    expect(ids(moveItem(b, "a", "blocked", 1))).toMatchObject({ todo: ["b"], blocked: ["x", "a", "y"] });
  });

  it("moves backwards across Columns", () => {
    const b = board({ todo: ["a"], complete: ["z"] });
    expect(ids(moveItem(b, "z", "todo", 0))).toMatchObject({ todo: ["z", "a"], complete: [] });
  });

  it("reorders within a Column", () => {
    const b = board({ todo: ["a", "b", "c"] });
    expect(ids(moveItem(b, "a", "todo", 2)).todo).toEqual(["b", "c", "a"]);
    expect(ids(moveItem(b, "c", "todo", 0)).todo).toEqual(["c", "a", "b"]);
  });

  it("clamps out-of-range Positions", () => {
    const b = board({ todo: ["a"], blocked: ["x"] });
    expect(ids(moveItem(b, "a", "blocked", 99)).blocked).toEqual(["x", "a"]);
    expect(ids(moveItem(b, "a", "blocked", -5)).blocked).toEqual(["a", "x"]);
  });

  it("does not mutate the input and ignores unknown ids", () => {
    const b = board({ todo: ["a", "b"] });
    moveItem(b, "a", "complete", 0);
    expect(ids(b).todo).toEqual(["a", "b"]);
    expect(moveItem(b, "nope", "complete", 0)).toBe(b);
  });

  it("moves a whole Stack", () => {
    const b = board({ todo: ["a", s("S", "x", "y")] });
    expect(ids(moveItem(b, "S", "blocked", 0))).toMatchObject({ todo: ["a"], blocked: [{ S: ["x", "y"] }] });
  });

  it("takes a Ticket out of its Stack", () => {
    const b = board({ todo: [s("S", "x", "y", "z")] });
    expect(ids(moveItem(b, "y", "blocked", 0))).toMatchObject({ todo: [{ S: ["x", "z"] }], blocked: ["y"] });
    expect(ids(moveItem(b, "y", "todo", 1)).todo).toEqual([{ S: ["x", "z"] }, "y"]);
  });
});

describe("moveIntoStack", () => {
  it("reorders within a Stack", () => {
    const b = board({ todo: [s("S", "x", "y", "z")] });
    expect(ids(moveIntoStack(b, "x", "S", 2)).todo).toEqual([{ S: ["y", "z", "x"] }]);
  });

  it("brings a Ticket in from another Column", () => {
    const b = board({ todo: [s("S", "x", "y")], blocked: ["a"] });
    expect(ids(moveIntoStack(b, "a", "S", 1))).toMatchObject({ todo: [{ S: ["x", "a", "y"] }], blocked: [] });
  });

  it("refuses to nest a Stack", () => {
    const b = board({ todo: [s("S", "x", "y"), s("T", "p", "q")] });
    expect(moveIntoStack(b, "T", "S", 0)).toBe(b);
  });
});

describe("stackOnto", () => {
  const create = { id: "N", name: "New" };

  it("creates a Stack at the target's Position, dropped Ticket on top", () => {
    const b = board({ todo: ["a", "b", "c"], blocked: ["x"] });
    const next = stackOnto(b, "x", "b", create);
    expect(ids(next)).toMatchObject({ todo: ["a", { N: ["x", "b"] }, "c"], blocked: [] });
    expect(next.todo[1]).toMatchObject({ name: "New" });
  });

  it("keeps the target's Position when the dropped Ticket was above it", () => {
    const b = board({ todo: ["a", "b", "c"] });
    expect(ids(stackOnto(b, "a", "c", create)).todo).toEqual(["b", { N: ["a", "c"] }]);
  });

  it("adds to the top of an existing Stack, via the Stack or any member", () => {
    const b = board({ todo: [s("S", "x", "y"), "a", "b"] });
    expect(ids(stackOnto(b, "a", "S", create)).todo).toEqual([{ S: ["a", "x", "y"] }, "b"]);
    expect(ids(stackOnto(b, "b", "y", create)).todo).toEqual([{ S: ["b", "x", "y"] }, "a"]);
  });

  it("ignores Stacks being dropped and self-drops", () => {
    const b = board({ todo: [s("S", "x", "y"), "a"] });
    expect(stackOnto(b, "S", "a", create)).toBe(b);
    expect(stackOnto(b, "a", "a", create)).toBe(b);
  });
});

describe("settle", () => {
  it("dissolves a one-Ticket Stack into its Position", () => {
    const b = board({ todo: ["a", s("S", "x"), "b"] });
    expect(ids(settle(b)).todo).toEqual(["a", "x", "b"]);
  });

  it("leaves real Stacks alone", () => {
    const b = board({ todo: [s("S", "x", "y")] });
    expect(ids(settle(b)).todo).toEqual([{ S: ["x", "y"] }]);
  });
});

describe("renameStack", () => {
  it("renames only Stacks", () => {
    const b = board({ todo: [s("S", "x", "y"), "a"] });
    expect(renameStack(b, "S", "Later").todo[0]).toMatchObject({ name: "Later" });
    expect(renameStack(b, "a", "Later")).toBe(b);
  });
});

describe("earliestDue", () => {
  it("picks the earliest due date, ignoring Tickets without one", () => {
    const stack = { id: "S", name: "S", tickets: [{ ...t("x"), dueDate: "2026-05-02" }, t("y"), { ...t("z"), dueDate: "2026-04-30" }] };
    expect(earliestDue(stack)).toBe("2026-04-30");
    expect(earliestDue({ id: "S", name: "S", tickets: [t("x")] })).toBeNull();
  });
});

describe("validateStackName", () => {
  it("requires a trimmed name of at most 60 characters", () => {
    expect(validateStackName("  ")).toMatchObject({ ok: false });
    expect(validateStackName(" Later ")).toEqual({ ok: true, value: "Later" });
    expect(validateStackName("a".repeat(60)).ok).toBe(true);
    expect(validateStackName("a".repeat(61)).ok).toBe(false);
  });
});

describe("validateTicketInput", () => {
  it("requires a non-blank title", () => {
    expect(validateTicketInput({ title: "   " }).ok).toBe(false);
  });

  it("trims and nulls empty optionals", () => {
    expect(validateTicketInput({ title: " Do it ", description: "  ", dueDate: "" })).toEqual({
      ok: true,
      value: { title: "Do it", description: null, dueDate: null },
    });
  });

  it("limits description to 280 characters", () => {
    expect(validateTicketInput({ title: "x", description: "a".repeat(280) }).ok).toBe(true);
    expect(validateTicketInput({ title: "x", description: "a".repeat(281) }).ok).toBe(false);
  });

  it("accepts only real calendar dates", () => {
    expect(validateTicketInput({ title: "x", dueDate: "2026-02-28" }).ok).toBe(true);
    expect(validateTicketInput({ title: "x", dueDate: "2026-02-30" }).ok).toBe(false);
    expect(validateTicketInput({ title: "x", dueDate: "tomorrow" }).ok).toBe(false);
  });
});
