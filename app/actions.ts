"use server";

import { revalidatePath } from "next/cache";
import { requireSignedIn } from "@/lib/auth";
import { isColumnId, validateStackName, validateTicketInput } from "@/lib/board";
import * as tickets from "@/lib/tickets";

export type ActionResult = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readForm(form: FormData) {
  return validateTicketInput({
    title: form.get("title"),
    description: form.get("description"),
    dueDate: form.get("dueDate"),
  });
}

export async function createTicketAction(form: FormData): Promise<ActionResult> {
  await requireSignedIn();
  const input = readForm(form);
  if (!input.ok) return input;
  await tickets.createTicket(input.value);
  revalidatePath("/");
  return { ok: true };
}

export async function updateTicketAction(id: string, form: FormData): Promise<ActionResult> {
  await requireSignedIn();
  if (!UUID.test(id)) return { ok: false, error: "Unknown ticket." };
  const input = readForm(form);
  if (!input.ok) return input;
  const found = await tickets.updateTicket(id, input.value);
  revalidatePath("/");
  return found ? { ok: true } : { ok: false, error: "Ticket no longer exists." };
}

/** Move a Ticket or Stack to `column` at `index`, outside any Stack. */
export async function moveAction(id: string, column: string, index: number): Promise<ActionResult> {
  await requireSignedIn();
  if (!UUID.test(id) || !isColumnId(column) || !Number.isInteger(index))
    return { ok: false, error: "Invalid move." };
  const found = await tickets.moveTo(id, column, index);
  revalidatePath("/");
  return found ? { ok: true } : { ok: false, error: "Ticket no longer exists." };
}

export async function moveToStackAction(id: string, stackId: string, index: number): Promise<ActionResult> {
  await requireSignedIn();
  if (!UUID.test(id) || !UUID.test(stackId) || !Number.isInteger(index)) return { ok: false, error: "Invalid move." };
  const found = await tickets.moveToStack(id, stackId, index);
  revalidatePath("/");
  return found ? { ok: true } : { ok: false, error: "Ticket or stack no longer exists." };
}

/**
 * Drop a Ticket onto another Ticket or a Stack. `create` names the new Stack when
 * the target is a loose Ticket; it is ignored when joining an existing Stack.
 */
export async function dropOntoAction(
  id: string,
  targetId: string,
  create?: { id: string; name: string },
): Promise<ActionResult> {
  await requireSignedIn();
  if (!UUID.test(id) || !UUID.test(targetId) || (create && !UUID.test(create.id))) return { ok: false, error: "Invalid move." };
  const name = create ? validateStackName(create.name) : null;
  if (name && !name.ok) return name;
  const found = await tickets.dropOnto(id, targetId, create && name?.ok ? { id: create.id, name: name.value } : null);
  revalidatePath("/");
  return found ? { ok: true } : { ok: false, error: "Ticket or stack no longer exists." };
}

export async function renameStackAction(id: string, raw: string): Promise<ActionResult> {
  await requireSignedIn();
  if (!UUID.test(id)) return { ok: false, error: "Unknown stack." };
  const name = validateStackName(raw);
  if (!name.ok) return name;
  const found = await tickets.renameStack(id, name.value);
  revalidatePath("/");
  return found ? { ok: true } : { ok: false, error: "Stack no longer exists." };
}

export async function archiveCompleteAction(): Promise<ActionResult> {
  await requireSignedIn();
  await tickets.archiveComplete();
  revalidatePath("/");
  return { ok: true };
}
