import { after } from "next/server";

const endpoint = "https://files.cartoonova.com/atelier/wake";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** A best-effort hint after commit, never part of the customer's response. */
export function wakeAtelier(event: "paid" | "photos", orderId: string): void {
  const token = process.env.CARTOONOVA_ATELIER_WAKE_TOKEN;
  if (!token || !uuid.test(orderId)) return;
  try {
    after(async () => {
      try {
        const response = await fetch(endpoint, {
          method: "POST", redirect: "error", cache: "no-store",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ event, order_id: orderId }),
          signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) console.warn("[atelier/wake] HTTP", response.status);
        await response.body?.cancel();
      } catch {
        console.warn("[atelier/wake] transport unavailable");
      }
    });
  } catch {
    console.warn("[atelier/wake] scheduling unavailable");
  }
}
