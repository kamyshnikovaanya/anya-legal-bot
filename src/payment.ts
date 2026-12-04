/** Состояния оплаты заказа: клиент подтвердил перевод — бот ждёт скрин, админ может проверить. */
export const awaitingPayment = new Map<number, number>();

export function markAwaitingPayment(userId: number, orderId: number): void {
  awaitingPayment.set(userId, orderId);
}

export function takeAwaitingPayment(userId: number): number | undefined {
  const id = awaitingPayment.get(userId);
  awaitingPayment.delete(userId);
  return id;
}

export function isAwaitingPayment(userId: number): boolean {
  return awaitingPayment.has(userId);
}
