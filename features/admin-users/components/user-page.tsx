"use client";

import { LogIn, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { ConfigActions, ConfigForm, DANGER_BUTTON_CLASS, ReadOnlySetting, SelectSetting } from "@/components/config-fields";
import { Initials } from "@/components/config-list";
import { TopBarMenu } from "@/components/overflow-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConfigSection } from "@/components/config-page";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type ActionState, idle } from "@/lib/actions";
import { fromActionState } from "@/lib/autosave";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { useAutosave } from "@/lib/use-autosave";
import { canOfferImpersonation } from "@/lib/auth/impersonation-policy";
import { StartImpersonation } from "@/features/impersonation/components/start-impersonation";
import { deleteUserAction, setUserDisabledAction, setUserRoleAction } from "../server/actions";
import { ResetTwoFactor } from "./reset-two-factor";
import { type UserTeam, UserTeamsTab } from "./user-teams-tab";
import { SeatBillNote } from "@/features/billing/components/seat-bill-note";
import type { SeatBill } from "@/features/billing/server/seat-note";

/** What the page shows of one account; dates are already written out by the server, in the page's language. */
export type UserPageData = {
  id: string; name: string; email: string; username: string | null; image: string | null;
  role: "user" | "admin"; disabled: boolean; emailVerified: boolean; twoFactorEnabled: boolean;
  impersonationConsent: "none" | "read" | "write";
  joined: string; lastActive: string | null;
};

/** 28 high; on a phone each takes the row, 44 high (the board's UserPhone). */
const ACTION_BUTTON = "h-7 font-normal max-medium:h-11 max-medium:w-full";

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

/** Delete, last and red: the account's email typed to confirm, then back to the list. */
function DeleteAccount({ user }: { user: UserPageData }) {
  const t = useTranslations("admin.user");
  const serverText = useServerText();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, dispatch, pending] = useActionState<ActionState, FormData>(deleteUserAction, idle);
  useEffect(() => {
    if (state.status === "success") router.replace("/settings/users");
  }, [state.status, router]);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" className={cn(DANGER_BUTTON_CLASS, ACTION_BUTTON)}>
          <Trash2 aria-hidden />
          {t("deleteButton")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deleteTitle", { name: user.name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form action={dispatch} className="flex flex-col gap-4">
          <input type="hidden" name="userId" value={user.id} />
          <FormField label={t("deleteConfirm", { email: user.email })} htmlFor="confirm-delete" error={serverText(state.fieldErrors?.confirm)}>
            <Input id="confirm-delete" name="confirm" autoComplete="off" className="h-8" />
          </FormField>
          {state.status === "error" && !state.fieldErrors && (
            <Alert variant="destructive">
              <AlertDescription>{serverText(state.message)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className="h-8">{t("cancel")}</AlertDialogCancel>
            <Button type="submit" disabled={pending} className="h-8 rounded-md bg-destructive-soft px-3 text-destructive hover:bg-destructive-soft/80">
              {pending && <Spinner />}
              {pending ? t("deleting") : t("deleteButton")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Disable (asks first: it signs them out) or Enable, then Delete. A refusal shows under the buttons. */
function AdminActions({ user, bill }: { user: UserPageData; bill: SeatBill | null }) {
  const t = useTranslations("admin.user");
  const serverText = useServerText();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const setDisabled = (disabled: boolean) =>
    startTransition(async () => {
      const result = await setUserDisabledAction(idle, fields({ userId: user.id, disabled: String(disabled) }));
      setError(result.status === "error" ? serverText(result.message) : undefined);
    });
  return (
    <>
      <ConfigActions error={error}>
        {user.disabled ? (
          <Button type="button" variant="outline" className={ACTION_BUTTON} disabled={pending} onClick={() => setDisabled(false)}>
            {pending && <Spinner />}
            {t("enable")}
          </Button>
        ) : (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" className={ACTION_BUTTON} disabled={pending}>
                {pending && <Spinner />}
                {t("disable")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("disableTitle", { name: user.name })}</AlertDialogTitle>
                <AlertDialogDescription>{t("disableDescription")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="h-8">{t("cancel")}</AlertDialogCancel>
                <AlertDialogAction className="h-8" onClick={() => setDisabled(true)}>{t("disable")}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <DeleteAccount user={user} />
      </ConfigActions>
      {user.disabled && <SeatBillNote bill={bill} way="enable" />}
    </>
  );
}

/**
 * ADM-016: the page's ⋮ with "Sign in as <name>", offered only where the server would allow it (it
 * checks again). The dialog sits outside the menu so closing the menu does not close it.
 */
function UserMenu({ user }: { user: UserPageData }) {
  const t = useTranslations("impersonation.start");
  const [open, setOpen] = useState(false);
  const consent = user.impersonationConsent;
  if (consent === "none" || !canOfferImpersonation({ self: false, target: { ...user, disabledAt: user.disabled ? new Date(0) : null } })) return null;
  return (
    <>
      <TopBarMenu>
        <DropdownMenuItem onSelect={() => setOpen(true)}>
          <LogIn aria-hidden />
          {t("button", { name: user.name })}
        </DropdownMenuItem>
      </TopBarMenu>
      <StartImpersonation userId={user.id} name={user.name} consent={consent} open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * One account's page: Settings / Users / <name>. One column, no tabs: who they are (picture, name,
 * email and status on one line, no card), their role (saved on change), the teams they are in,
 * two-factor and sign-in activity, then the admin actions, Delete last and red. Your own account
 * shows no role control and no actions: another admin changes those, so nobody locks themselves out.
 */
export function UserPage({ user, teams, self, bill = null }: {
  user: UserPageData;
  teams: readonly UserTeam[];
  self: boolean;
  /** What enabling this (disabled) account does to the bill (`addedSeatBill`). */
  bill?: SeatBill | null;
}) {
  const t = useTranslations("admin");
  const roleName = (role: "user" | "admin") => t("users.roleName", { role });
  const form = useAutosave({ role: user.role as string }, async (values) =>
    fromActionState(await setUserRoleAction(idle, fields({ userId: user.id, role: values.role }))),
  );
  const handle = user.username ? `/${user.username}` : null;
  const state = user.disabled ? "disabled" : user.emailVerified ? "active" : "unverified";
  // Inside the actions' sentence the status is a word in lower case; at the start of the line it reads as the list's label.
  const status = t(`user.${({ disabled: "statusDisabled", active: "statusActive", unverified: "statusUnverified" } as const)[state]}`);
  const label = t(`users.status.${state}`);
  return (
    <SettingsFrame crumbs={[{ label: user.name }]} actions={self ? undefined : <UserMenu user={user} />}>
      <div className="flex items-center gap-3">
        <Initials name={user.name} image={user.image} size="picture" />
        <div className="flex min-w-0 flex-col">
          <span className="text-[15px] font-semibold break-words">{user.name}</span>
          {/* The address and the username each stay whole: on a narrow screen the username takes the next line. */}
          <span className="flex min-w-0 flex-wrap gap-x-1 text-sm text-muted-foreground">
            <span title={user.email} className="max-w-full truncate">{user.email}</span>
            {handle && (
              <span title={handle} className="max-w-full truncate">
                <span aria-hidden>{"· "}</span>
                {handle}
              </span>
            )}
          </span>
          <span className={cn("text-xs", user.disabled ? "text-destructive" : "text-muted-foreground")}>
            {label} · {t("user.sessionsDescription", { lastActive: user.lastActive ?? t("user.never"), joined: user.joined })}
          </span>
        </div>
      </div>
      <ConfigForm form={form}>
        <ConfigSection id="role-heading" title={t("user.roleTitle")} description={t("user.roleDescription")}>
          {self ? (
            <ReadOnlySetting id="role" label={t("user.roleLabel")} value={roleName("admin")} hint={t("user.roleHintSelf")} />
          ) : (
            <SelectSetting form={form} name="role" label={t("user.roleLabel")} options={[["user", roleName("user")], ["admin", roleName("admin")]]} />
          )}
        </ConfigSection>
      </ConfigForm>
      <UserTeamsTab name={user.name} teams={teams} />
      <ConfigSection
        id="two-factor-heading"
        title={t("user.twoFactorTitle")}
        description={user.twoFactorEnabled ? t("user.twoFactorOn", { name: user.name }) : t("user.twoFactorOff", { name: user.name })}
      >
        {user.twoFactorEnabled && !self && <ResetTwoFactor userId={user.id} name={user.name} />}
      </ConfigSection>
      <ConfigSection id="admin-heading" title={t("user.actionsTitle")} description={self ? t("user.actionsSelf") : t("user.actionsOther", { status })}>
        {!self && <AdminActions user={user} bill={bill} />}
      </ConfigSection>
    </SettingsFrame>
  );
}
