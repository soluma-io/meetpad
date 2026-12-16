"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { BILLING_HREF } from "@/features/billing/plan";

/** The trial notice's way to Settings > Billing, on every page but that one. */
export function AddBillingLink({ label }: { label: string }) {
  if (usePathname() === BILLING_HREF) return null;
  return (
    <Button asChild size="sm" variant="outline" className="h-7 shrink-0 pointer-coarse:h-11">
      <Link href={BILLING_HREF}>{label}</Link>
    </Button>
  );
}
