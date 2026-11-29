import { cache } from "react";
import { getOrderById } from "@/lib/db";
import { parseOrderTrackingToken } from "@/lib/emailToken";

export const lireCommandeSignee = cache(async (token: string) => {
  const orderId = parseOrderTrackingToken(token);
  return orderId ? await getOrderById(orderId) : null;
});
