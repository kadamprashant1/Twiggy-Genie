import type { Metadata } from "next";
import OrderTracking from "@/components/OrderTracking";
import { getServerApiUrl } from "@/lib/server-api-url";

export const metadata: Metadata = {
  title: "Order tracking | Twiggy Genie",
  description: "Confirm your cart, follow your delivery, and see your last order details.",
};

export default function OrderTrackingPage() {
  return <OrderTracking apiUrl={getServerApiUrl()} />;
}
