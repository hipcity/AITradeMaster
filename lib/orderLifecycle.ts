/**
 * OrderLifecycle — Formal order state machine for Hunters Edge.
 *
 * States:
 *   PENDING_SUBMIT   → submitted to our server, awaiting broker acknowledgment
 *   WORKING          → broker acknowledged, waiting for fill
 *   PARTIALLY_FILLED → some contracts filled, remaining still working
 *   FILLED           → fully filled, position created
 *   CANCEL_REQUESTED → cancel sent to broker, awaiting confirmation
 *   CANCELLED        → confirmed cancelled (may have partial fills)
 *   REJECTED         → broker rejected the order
 *
 * Navigation-safe: the singleton `orderLifecycle` instance lives at module
 * scope and survives component unmounts. UI components guard their callbacks
 * with a `mountedRef` to avoid updating unmounted state.
 *
 * Guardrail re-check: on every partial fill, `onGuardrailRecheck` is called.
 * If it returns `{ cancel: true }`, an emergency cancel is sent immediately.
 */

import * as api from './api';

// ─── Types ────────────────────────────────────────────────────────────────────

export type OrderStatus =
  | 'PENDING_SUBMIT'
  | 'WORKING'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'REJECTED';

export interface PartialFill {
  quantity: number;
  price: number;
  timestamp: string;
}

export interface ManagedOrder {
  id: string;                   // internal order ID (from our server)
  cbOrderId?: string;           // Coinbase order ID (if Coinbase order)
  symbol: string;
  direction: 'LONG' | 'SHORT';
  requestedQty: number;
  filledQty: number;
  remainingQty: number;
  fills: PartialFill[];
  averageFillPrice: number | null;
  status: OrderStatus;
  submittedAt: string;
  updatedAt: string;
  rejectionReason?: string;
  isCoinbase: boolean;
}

export interface OrderLifecycleCallbacks {
  onStatusChange:      (order: ManagedOrder) => void;
  onPartialFill:       (order: ManagedOrder, fill: PartialFill) => void;
  onFilled:            (order: ManagedOrder) => void;
  onRejected:          (order: ManagedOrder) => void;
  onCancelled:         (order: ManagedOrder) => void;
  /**
   * Called on every partial fill so the caller can re-run guardrails.
   * Return `{ cancel: true, reason: '...' }` to trigger an emergency cancel
   * of the remaining quantity.
   */
  onGuardrailRecheck?: (order: ManagedOrder) => { cancel: boolean; reason?: string };
}

// ─── Constants ────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS  = 2_000;  // poll TastyTrade every 2 s
const MAX_POLL_ATTEMPTS = 25;     // 50 s total before giving up on fill confirmation

// ─── Service ─────────────────────────────────────────────────────────────────

export class OrderLifecycleService {
  private activeOrders = new Map<string, ManagedOrder>();
  private pollTimers   = new Map<string, ReturnType<typeof setInterval>>();
  private pollAttempts = new Map<string, number>();

  // ─── Submit mock/internal order ─────────────────────────────────────────────
  /**
   * Submit a paper order through our internal simulator.
   * The server fills MARKET orders immediately, so we transition straight to FILLED.
   */
  async submitMockOrder(
    params: Parameters<typeof api.placeOrder>[0],
    callbacks: OrderLifecycleCallbacks,
  ): Promise<ManagedOrder> {
    const pendingId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const order: ManagedOrder = {
      id: pendingId,
      symbol: params.symbol,
      direction: params.direction,
      requestedQty: params.quantity,
      filledQty: 0,
      remainingQty: params.quantity,
      fills: [],
      averageFillPrice: null,
      status: 'PENDING_SUBMIT',
      submittedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isCoinbase: false,
    };

    this.activeOrders.set(pendingId, order);
    callbacks.onStatusChange(order);

    try {
      const result = await api.placeOrder(params);
      const filled: ManagedOrder = {
        ...order,
        id: result.order.id,
        filledQty: params.quantity,
        remainingQty: 0,
        averageFillPrice: result.fillPrice,
        fills: [{ quantity: params.quantity, price: result.fillPrice, timestamp: new Date().toISOString() }],
        status: 'FILLED',
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.delete(pendingId);
      this.activeOrders.set(filled.id, filled);
      callbacks.onStatusChange(filled);
      callbacks.onFilled(filled);
      return filled;
    } catch (err: any) {
      const rejected: ManagedOrder = {
        ...order,
        status: 'REJECTED',
        rejectionReason: err.message ?? String(err),
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(pendingId, rejected);
      callbacks.onStatusChange(rejected);
      callbacks.onRejected(rejected);
      throw err;
    }
  }

  // ─── Submit TastyTrade paper order ──────────────────────────────────────────
  /**
   * Submit a live paper order to TastyTrade CERT, then poll for fill confirmation.
   * Partial fills trigger guardrail re-check via `onGuardrailRecheck`.
   */
  async submitTastyOrder(
    params: Parameters<typeof api.placeTastytradeOrder>[0],
    callbacks: OrderLifecycleCallbacks,
  ): Promise<ManagedOrder> {
    const pendingId = `tt_pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const order: ManagedOrder = {
      id: pendingId,
      symbol: params.symbol,
      direction: params.direction,
      requestedQty: params.quantity,
      filledQty: 0,
      remainingQty: params.quantity,
      fills: [],
      averageFillPrice: null,
      status: 'PENDING_SUBMIT',
      submittedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isCoinbase: true,
    };

    this.activeOrders.set(pendingId, order);
    callbacks.onStatusChange(order);

    let submitted: Awaited<ReturnType<typeof api.placeTastytradeOrder>>;
    try {
      submitted = await api.placeTastytradeOrder(params);
    } catch (err: any) {
      const rejected: ManagedOrder = {
        ...order,
        status: 'REJECTED',
        rejectionReason: err.message ?? String(err),
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(pendingId, rejected);
      callbacks.onStatusChange(rejected);
      callbacks.onRejected(rejected);
      throw err;
    }

    // Transition PENDING_SUBMIT → WORKING
    const working: ManagedOrder = {
      ...order,
      cbOrderId: submitted.cbOrderId ?? submitted.ttOrderId,
      status: 'WORKING',
      updatedAt: new Date().toISOString(),
    };
    this.activeOrders.set(pendingId, working);
    callbacks.onStatusChange(working);

    this.pollAttempts.set(pendingId, 0);
    this.startPollLoop(pendingId, submitted.cbOrderId ?? submitted.ttOrderId ?? '', submitted.estimatedFillPrice, callbacks);

    return working;
  }

  // ─── Cancel order ────────────────────────────────────────────────────────────
  /**
   * Request cancellation. Transitions to CANCEL_REQUESTED immediately,
   * then waits for server confirmation before moving to CANCELLED.
   * If the cancel API call fails, reverts to the prior state.
   */
  async cancelOrder(orderId: string, callbacks: OrderLifecycleCallbacks): Promise<void> {
    const order = this.activeOrders.get(orderId);
    if (!order) throw new Error(`Order ${orderId} not tracked by lifecycle manager`);

    const terminal: OrderStatus[] = ['FILLED', 'CANCELLED', 'REJECTED'];
    if (terminal.includes(order.status)) {
      throw new Error(`Cannot cancel — order is already ${order.status}`);
    }

    const cancelRequested: ManagedOrder = {
      ...order,
      status: 'CANCEL_REQUESTED',
      updatedAt: new Date().toISOString(),
    };
    this.activeOrders.set(orderId, cancelRequested);
    callbacks.onStatusChange(cancelRequested);

    try {
      await api.cancelOrder(orderId);
      this.stopPollLoop(orderId);

      const cancelled: ManagedOrder = {
        ...cancelRequested,
        status: 'CANCELLED',
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(orderId, cancelled);
      callbacks.onStatusChange(cancelled);
      callbacks.onCancelled(cancelled);
    } catch (err) {
      // Revert to the previous working/partial state so the user can retry
      this.activeOrders.set(orderId, order);
      callbacks.onStatusChange(order);
      console.error(`OrderLifecycle: cancel failed for ${orderId}:`, err);
      throw err;
    }
  }

  // ─── Read ─────────────────────────────────────────────────────────────────

  getOrder(orderId: string): ManagedOrder | undefined {
    return this.activeOrders.get(orderId);
  }

  getActiveOrders(): ManagedOrder[] {
    const working: OrderStatus[] = ['PENDING_SUBMIT', 'WORKING', 'PARTIALLY_FILLED', 'CANCEL_REQUESTED'];
    return [...this.activeOrders.values()].filter(o => working.includes(o.status));
  }

  destroy(): void {
    for (const [id] of this.pollTimers) this.stopPollLoop(id);
    this.activeOrders.clear();
  }

  // ─── Poll loop ────────────────────────────────────────────────────────────

  private startPollLoop(
    orderId: string,
    cbOrderId: string,
    estimatedFillPrice: number,
    callbacks: OrderLifecycleCallbacks,
  ): void {
    const timer = setInterval(async () => {
      const current = this.activeOrders.get(orderId);
      if (!current) { this.stopPollLoop(orderId); return; }

      const terminal: OrderStatus[] = ['FILLED', 'CANCELLED', 'REJECTED'];
      if (terminal.includes(current.status)) { this.stopPollLoop(orderId); return; }

      const attempts = (this.pollAttempts.get(orderId) ?? 0) + 1;
      this.pollAttempts.set(orderId, attempts);

      if (attempts > MAX_POLL_ATTEMPTS) {
        this.stopPollLoop(orderId);
        console.warn(
          `OrderLifecycle: fill poll timed out for Coinbase order ${cbOrderId} after ` +
          `${MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS / 1000}s. Check Coinbase directly.`
        );
        // Don't fabricate a terminal state — leave as WORKING with a warning
        const timedOut: ManagedOrder = {
          ...current,
          rejectionReason: `Fill confirmation timed out — verify in Coinbase (order ${cbOrderId}).`,
          updatedAt: new Date().toISOString(),
        };
        this.activeOrders.set(orderId, timedOut);
        callbacks.onStatusChange(timedOut);
        return;
      }

      try {
        const statusRes = await api.pollTastytradeOrderFill(cbOrderId);
        this.applyStatusUpdate(orderId, statusRes, estimatedFillPrice, callbacks);
      } catch (err) {
        // Non-fatal — keep polling; log but don't count against max attempts
        console.warn(`OrderLifecycle: poll error for Coinbase order ${cbOrderId} (attempt ${attempts}):`, err);
      }
    }, POLL_INTERVAL_MS);

    this.pollTimers.set(orderId, timer);
  }

  // ─── Status update processor ─────────────────────────────────────────────

  private applyStatusUpdate(
    orderId: string,
    statusRes: Awaited<ReturnType<typeof api.pollTastytradeOrderFill>>,
    estimatedFillPrice: number,
    callbacks: OrderLifecycleCallbacks,
  ): void {
    const current = this.activeOrders.get(orderId);
    if (!current) return;

    const ttStatus    = statusRes.status;
    const isFilled    = statusRes.filled;
    const isCancelled = ttStatus === 'Cancelled' || ttStatus === 'Expired';
    const isRejected  = ttStatus === 'Rejected' || ttStatus === 'Rejected - Incomplete';

    const fillPrice  = statusRes.filledPrice ?? estimatedFillPrice;
    // Use server-provided quantities if available; fall back to full/zero
    const filledQty  = statusRes.filledQty   ?? (isFilled ? current.requestedQty : current.filledQty);
    const remaining  = statusRes.remainingQty ?? (isFilled ? 0 : current.remainingQty);

    // ── Terminal: REJECTED ───────────────────────────────────────────────────
    if (isRejected) {
      this.stopPollLoop(orderId);
      const rejected: ManagedOrder = {
        ...current,
        status: 'REJECTED',
        rejectionReason: `TastyTrade rejected: ${ttStatus}`,
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(orderId, rejected);
      callbacks.onStatusChange(rejected);
      callbacks.onRejected(rejected);
      return;
    }

    // ── Terminal: CANCELLED ──────────────────────────────────────────────────
    if (isCancelled) {
      this.stopPollLoop(orderId);
      const cancelled: ManagedOrder = {
        ...current,
        status: 'CANCELLED',
        remainingQty: 0,
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(orderId, cancelled);
      callbacks.onStatusChange(cancelled);
      callbacks.onCancelled(cancelled);
      return;
    }

    // ── New fill detected (partial or full) ──────────────────────────────────
    if (filledQty > current.filledQty) {
      const newFillQty = filledQty - current.filledQty;
      const fill: PartialFill = {
        quantity: newFillQty,
        price: fillPrice,
        timestamp: new Date().toISOString(),
      };

      // Recalculate weighted average fill price
      const prevCost   = current.fills.reduce((s, f) => s + f.price * f.quantity, 0);
      const newCost    = fill.price * fill.quantity;
      const avgFill    = (prevCost + newCost) / filledQty;

      const updated: ManagedOrder = {
        ...current,
        filledQty,
        remainingQty: remaining,
        fills: [...current.fills, fill],
        averageFillPrice: avgFill,
        status: isFilled ? 'FILLED' : 'PARTIALLY_FILLED',
        updatedAt: new Date().toISOString(),
      };
      this.activeOrders.set(orderId, updated);

      if (isFilled) {
        // ── Fully filled ──────────────────────────────────────────────────────
        this.stopPollLoop(orderId);
        callbacks.onStatusChange(updated);
        callbacks.onFilled(updated);
      } else {
        // ── Partial fill ─────────────────────────────────────────────────────
        callbacks.onStatusChange(updated);
        callbacks.onPartialFill(updated, fill);

        // Guardrail re-check on partial fill
        if (callbacks.onGuardrailRecheck) {
          try {
            const { cancel, reason } = callbacks.onGuardrailRecheck(updated);
            if (cancel) {
              console.warn(
                `OrderLifecycle: guardrail violation after partial fill — requesting emergency cancel. ` +
                `Reason: ${reason ?? 'unspecified'}`
              );
              this.cancelOrder(orderId, callbacks).catch(e =>
                console.error('OrderLifecycle: emergency cancel after guardrail violation failed:', e)
              );
            }
          } catch (e) {
            console.error('OrderLifecycle: guardrail re-check threw:', e);
          }
        }
      }
    }
  }

  private stopPollLoop(orderId: string): void {
    const timer = this.pollTimers.get(orderId);
    if (timer) { clearInterval(timer); this.pollTimers.delete(orderId); }
    this.pollAttempts.delete(orderId);
  }
}

// ─── Module-level singleton ────────────────────────────────────────────────────
// Shared across all components — navigation-safe because it lives outside React.
export const orderLifecycle = new OrderLifecycleService();