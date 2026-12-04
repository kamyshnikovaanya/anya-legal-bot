import { getOrderByUser, updateOrder, saveMessage } from "./db";
import type { Order } from "./db";

/** Небольшое состояние диалога в памяти: сбор ответов по шагам. */
type Flow = { serviceCode: string; tier: "base" | "ext"; step: number; answers: Record<string, string> };
const flows = new Map<number, Flow>();

export function startFlow(userId: number, serviceCode: string, tier: "base" | "ext"): Flow {
  const flow: Flow = { serviceCode, tier, step: 0, answers: {} };
  flows.set(userId, flow);
  return flow;
}

export function getFlow(userId: number): Flow | undefined {
  return flows.get(userId);
}

export function clearFlow(userId: number): void {
  flows.delete(userId);
}

export function saveAnswers(orderId: number, answers: Record<string, string>): void {
  updateOrder(orderId, { answers: JSON.stringify(answers) });
}

export function logMsg(userId: number, role: string, text: string): void {
  saveMessage(userId, role, text.slice(0, 2000));
}

export function orderOf(userId: number): Order | null {
  return getOrderByUser(userId);
}
