import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { ConfigChips, ConfigCell, ConfigSearch, ConfigTable, ConfigTableRow, Initials } from "@/components/config-list";
import { ConfigSection } from "@/components/config-page";
import { PrimaryAction } from "@/components/shell/primary-action";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { InviteUsersSheet } from "@/features/admin-users/components/invite-users-sheet";
import { addedSeatBill } from "@/features/billing/server/seat-note";
import { PendingInvitations } from "@/features/admin-users/components/pending-invitations";
import { UserFilters } from "@/features/admin-users/components/user-filters";
import { listInstanceInvitations } from "@/features/admin-users/server/invitations";
import { listUsers, type UserFilter, USERS_PAGE_SIZE, userCounts } from "@/features/admin-users/server/service";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { requireAdmin } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("admin.meta"))("users") };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function parseFilter(params: Record<string, string | string[] | undefined>): UserFilter {
  const role = one(params.role);
  const status = one(params.status);
  const page = Number(one(params.page));
  return {
    query: one(params.q)?.slice(0, 100) || undefined,
    role: role === "admin" || role === "user" ? role : undefined,
    status: status === "active" || status === "disabled" ? status : undefined,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Account, Username, Role, Status, Joined, Last active, the chevron; a phone keeps Account, Status and the chevron. */
const GRID = "grid-cols-[minmax(0,1fr)_72px_16px] medium:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_100px_90px_100px_100px_16px]";
const WIDE = "max-medium:hidden";

/** A date in the page's language: month and day within this year, the whole date otherwise. */
function dayFormatter(locale: string, now: Date) {
  const sameYear = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const otherYear = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  return (d: Date) => (d.getUTCFullYear() === now.getUTCFullYear() ? sameYear : otherYear).format(d);
}

/**
 * Settings > Users (admins): search, Filter (role, status) and chips with counts; a row opens the
 * account's page, except your own. "+ Invite" opens the Invite sheet (`?sheet=invite`); invitations
 * not used yet show under the accounts. Who may sign up is Access; what a new account starts with is General.
 */
export default async function UsersAdminPage({ searchParams }: PageProps<"/settings/users">) {
  const admin = await requireAdmin();
  const params = await searchParams;
  const filter = parseFilter(params);
  const db = getDb();
  const now = new Date();
  const [t, locale] = await Promise.all([getTranslations("admin.users"), getLocale()]);
  const day = dayFormatter(locale, now);
  const [{ rows, total }, counts, invitations] = await Promise.all([listUsers(db, filter), userCounts(db), listInstanceInvitations(db)]);
  const page = filter.page ?? 1;
  const pages = Math.max(1, Math.ceil(total / USERS_PAGE_SIZE));
  const href = (f: UserFilter) => {
    const qs = new URLSearchParams({
      ...(f.query && { q: f.query }),
      ...(f.role && { role: f.role }),
      ...(f.status && { status: f.status }),
      ...(f.page && f.page > 1 && { page: String(f.page) }),
    }).toString();
    return qs ? `/settings/users?${qs}` : "/settings/users";
  };
  const from = total === 0 ? 0 : (page - 1) * USERS_PAGE_SIZE + 1;
  const filtered = Boolean(filter.query || filter.role || filter.status);
  const query: UserFilter = { query: filter.query };

  const list = (
    <ConfigSection id="accounts-heading" title={t("accountsTitle")} description={t("accountsDescription")}>
      <ConfigSearch label={t("searchLabel")} placeholder={t("searchPlaceholder")} defaultValue={filter.query} hidden={{ role: filter.role, status: filter.status }}>
        <UserFilters role={filter.role} status={filter.status} />
      </ConfigSearch>
      <ConfigChips
        label={t("quickFilters")}
        chips={[
          { label: t("chips.all"), count: counts.total, href: href(query), current: !filter.role && !filter.status },
          { label: t("chips.administrators"), count: counts.admins, href: href({ ...query, role: "admin", status: "active" }), current: filter.role === "admin" && filter.status === "active" },
          { label: t("chips.disabled"), count: counts.disabled, href: href({ ...query, status: "disabled" }), current: !filter.role && filter.status === "disabled" },
        ]}
      />
      <ConfigTable
        label={t("tableLabel")}
        grid={GRID}
        columns={[{ label: t("columns.account") }, { label: t("columns.username"), className: WIDE }, { label: t("columns.role"), className: WIDE }, { label: t("columns.status") }, { label: t("columns.joined"), className: WIDE }, { label: t("columns.lastActive"), className: WIDE }, { label: "" }]}
        empty={rows.length ? undefined : filtered ? t("emptyFiltered") : t("empty")}
      >
        {rows.map((row) => {
          const self = row.id === admin.id;
          const status = row.disabledAt ? t("status.disabled") : row.emailVerified ? t("status.active") : t("status.unverified");
          return (
            <ConfigTableRow
              key={row.id}
              grid={GRID}
              href={self ? undefined : `/settings/users/${row.id}`}
              label={t("open", { name: row.name })}
              data-testid={`user-row-${row.email}`}
            >
              <span role="cell" className="flex min-w-0 items-center gap-2 py-1.5">
                <Initials name={row.name} image={row.image} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">
                    {row.name}
                    {self && <span className="text-muted-foreground"> {t("you")}</span>}
                  </span>
                  <span title={row.email} className="truncate text-xs text-muted-foreground">{row.email}</span>
                </span>
              </span>
              <ConfigCell title={row.username ? `/${row.username}` : undefined} className={`${WIDE} text-muted-foreground`}>
                {row.username && `/${row.username}`}
              </ConfigCell>
              <ConfigCell className={WIDE}>{t("roleName", { role: row.role })}</ConfigCell>
              <ConfigCell className={row.disabledAt ? "text-destructive" : "text-muted-foreground"}>{status}</ConfigCell>
              <ConfigCell className={`${WIDE} tabular-nums text-muted-foreground`}>{day(row.createdAt)}</ConfigCell>
              <ConfigCell className={`${WIDE} tabular-nums text-muted-foreground`}>{row.lastSeenAt ? day(row.lastSeenAt) : t("never")}</ConfigCell>
            </ConfigTableRow>
          );
        })}
      </ConfigTable>
      {total > 0 && (
        <nav aria-label={t("paginationLabel")} className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
          <span>
            {t("range", { from, to: Math.min(page * USERS_PAGE_SIZE, total), total })}
          </span>
          {page > 1 && (
            <Button asChild variant="outline" size="bar">
              <Link href={href({ ...filter, page: page - 1 })}>{t("previous")}</Link>
            </Button>
          )}
          {page < pages && (
            <Button asChild variant="outline" size="bar">
              <Link href={href({ ...filter, page: page + 1 })}>{t("next")}</Link>
            </Button>
          )}
        </nav>
      )}
    </ConfigSection>
  );

  const pending = invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, invited: day(i.createdAt), expired: i.expiresAt <= now }));
  const here = href(filter);
  const inviteHref = `${here}${here.includes("?") ? "&" : "?"}sheet=invite`;

  return (
    <SettingsFrame
      kind="list"
      actions={<PrimaryAction href={inviteHref} label={t("inviteShort")} />}
      sheet={
        one(params.sheet) === "invite" && (
          <InviteUsersSheet
            closeHref={here}
            bill={await addedSeatBill(db, { mayOpenBilling: true, locale: await getLocale(), timeZone: admin.timeZone ?? "UTC" })}
          />
        )
      }
    >
      {list}
      <PendingInvitations invitations={pending} />
    </SettingsFrame>
  );
}
