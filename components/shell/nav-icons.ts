import {
  AppWindow, Blocks, Building2, Calendar, CalendarClock, CalendarDays, CalendarSync, CircleCheckBig, CircleHelp, ClipboardList, Clock,
  CreditCard, FileText, Gauge, House, KeyRound, LayoutGrid, type LucideIcon, Palette, ReceiptText, Repeat, Route, ScrollText, Settings, Shield,
  ShieldCheck, SlidersHorizontal, User, UserCheck, Users, Webhook, Workflow,
} from "lucide-react";
import type { NavIcon } from "@/features/dashboard/nav";

/** One glyph per place and per Settings section: the sidebar row and the top bar that names it use the same one. */
export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  home: House, bookings: CalendarDays, "event-types": LayoutGrid, "routing-forms": Route, availability: Clock,
  teams: Users, calendars: Calendar, settings: Settings,
  profile: User, preferences: SlidersHorizontal, security: ShieldCheck, integrations: AppWindow, help: CircleHelp,
  general: Building2, users: Users, access: KeyRound, branding: Palette, payments: CreditCard, billing: ReceiptText, "audit-log": ScrollText,
  // The event type editor's sections (its sidebar takes over like Settings').
  "section-basics": FileText, "section-availability": CalendarClock, "section-hosts": Users, "section-assignment": UserCheck,
  "section-booking-form": ClipboardList, "section-confirmation": CircleCheckBig, "section-appearance": Palette,
  "section-payments": CreditCard, "section-recurring": Repeat, "section-limits": Gauge, "section-reschedule": CalendarSync,
  "section-privacy": Shield, "section-apps": Blocks, "section-workflows": Workflow, "section-webhooks": Webhook,
};
