"use client";

import { Copy, Download, KeyRound, ShieldOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useState, useTransition } from "react";
import { ConfigSection } from "@/components/config-page";
import { DANGER_BUTTON_CLASS } from "@/components/config-fields";
import { FormField } from "@/components/form-field";
import { LockedReason } from "@/components/locked-reason";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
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
import { useServerText } from "@/lib/i18n/server-text-client";
import { backupCodesText, manualKey } from "../two-factor-policy";
import {
  type BackupCodesState,
  confirmTwoFactorAction,
  disableTwoFactorAction,
  regenerateBackupCodesAction,
  startTwoFactorSetupAction,
  type TwoFactorSetupState,
} from "../server/two-factor-actions";
import { QrCode } from "./qr-code";

type Phase = "off" | "password" | "scan" | "codes" | "on";
type Action<S extends ActionState> = (prev: S, formData: FormData) => Promise<S>;

export type TwoFactorSettingsProps = {
  enabled: boolean;
  /** False for a member who signs in only by email link or a provider: no password is asked. */
  hasPassword: boolean;
  email: string;
  /** The instance requires two-factor: turning it off warns that setup comes back. */
  required: boolean;
  /** Called after the backup codes are saved (the required-setup page goes on from there). */
  onEnabled?: () => void;
  /** Why the controls are off (an admin is signed in as the member; the server refuses them too). */
  locked?: string;
};

const LOCKED_ID = "two-factor-locked";

/** Runs an action with the form's fields, keeps a refusal to show, and hands on a success. */
function useAction() {
  const [pending, startTransition] = useTransition();
  const [refused, setRefused] = useState<ActionState>(idle);
  const run = <S extends ActionState>(action: Action<S>, data: FormData, onSuccess: (state: S) => void) =>
    startTransition(async () => {
      const state = await action(idle as S, data);
      if (state.status === "success") {
        setRefused(idle);
        onSuccess(state);
      } else setRefused(state);
    });
  return { pending, refused, run, clear: () => setRefused(idle) };
}

function Refusal({ state }: { state: ActionState }) {
  const st = useServerText();
  if (state.status !== "error" || !state.message) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{st(state.message)}</AlertDescription>
    </Alert>
  );
}

function PasswordField({ id, error }: { id: string; error?: string }) {
  const t = useTranslations("twoFactor.panel");
  const st = useServerText();
  return (
    <FormField label={t("password")} htmlFor={id} hint={t("passwordHint")} error={st(error)}>
      <Input id={id} name="password" type="password" autoComplete="current-password" className="h-8" />
    </FormField>
  );
}

/** The codes, once: a list, Copy and Download, then "I've saved them". */
function BackupCodes({ codes, email, onDone }: { codes: string[]; email: string; onDone: () => void }) {
  const t = useTranslations("twoFactor.panel");
  const [copied, setCopied] = useState(false);
  const text = backupCodesText(t("backupHeading", { email }), codes);
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "backup-codes.txt";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <ConfigSection id="backup-codes-heading" title={t("backupTitle")} description={t("backupDescription")}>
      <ul aria-label={t("backupListLabel")} data-testid="backup-codes" className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-border p-3 font-mono text-sm medium:grid-cols-3">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-col gap-2 medium:flex-row">
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            } catch {
              // Clipboard denied (insecure context): Download still works.
            }
          }}
        >
          <Copy aria-hidden />
          {copied ? t("copied") : t("copy")}
        </Button>
        <Button type="button" variant="outline" onClick={download}>
          <Download aria-hidden />
          {t("download")}
        </Button>
        <Button type="button" onClick={onDone}>
          {t("saved")}
        </Button>
      </div>
    </ConfigSection>
  );
}

/** A confirm dialog asking for the password (when the account has one) before an action runs. */
function PasswordDialog<S extends ActionState>({ trigger, title, body, confirm, hasPassword, action, onSuccess, danger }: {
  trigger: ReactNode; title: string; body: string; confirm: string; hasPassword: boolean;
  action: Action<S>; onSuccess: (state: S) => void; danger?: boolean;
}) {
  const t = useTranslations("twoFactor.panel");
  const [open, setOpen] = useState(false);
  const { pending, refused, run, clear } = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    run(action, new FormData(event.currentTarget), (state) => {
      setOpen(false);
      onSuccess(state);
    });
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) clear();
      }}
    >
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {hasPassword && <PasswordField id={`${danger ? "off" : "codes"}-password`} error={refused.fieldErrors?.password} />}
          <Refusal state={refused} />
          <AlertDialogFooter>
            <AlertDialogCancel className="h-8">{t("cancel")}</AlertDialogCancel>
            <Button type="submit" disabled={pending} className={danger ? "h-8 rounded-md bg-destructive-soft px-3 text-destructive hover:bg-destructive-soft/80" : "h-8 rounded-md"}>
              {pending && <Spinner />}
              {pending ? t("pending") : confirm}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Two-factor sign-in with an authenticator app: set up (password, QR code or key, a first code,
 * then the backup codes once), new backup codes, and turning it off. Used on Settings, Security
 * and on the setup page an instance that requires two-factor sends members to.
 */
export function TwoFactorSettings({ enabled, hasPassword, email, required, onEnabled, locked }: TwoFactorSettingsProps) {
  const t = useTranslations("twoFactor.panel");
  const st = useServerText();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(enabled ? "on" : "off");
  const [setup, setSetup] = useState<TwoFactorSetupState>(idle);
  const [codes, setCodes] = useState<string[]>([]);
  const { pending, refused, run, clear } = useAction();

  const lock = locked ? { disabled: true, "data-locked": "", "aria-describedby": LOCKED_ID } : {};
  const reason = locked && <LockedReason id={LOCKED_ID}>{locked}</LockedReason>;

  const begin = (data: FormData) =>
    run(startTwoFactorSetupAction, data, (state) => {
      setSetup(state);
      setCodes(state.backupCodes ?? []);
      setPhase("scan");
    });
  const codesSaved = () => {
    setPhase("on");
    if (onEnabled) onEnabled();
    else router.refresh();
  };

  if (phase === "codes") return <BackupCodes codes={codes} email={email} onDone={codesSaved} />;

  if (phase === "on") {
    return (
      <ConfigSection id="two-factor-heading" title={t("title")} description={t("descriptionOn")}>
        <div className="flex flex-col gap-2 medium:flex-row">
          <PasswordDialog<BackupCodesState>
            trigger={
              <Button type="button" variant="outline" {...lock}>
                <KeyRound aria-hidden />
                {t("regenerate")}
              </Button>
            }
            title={t("regenerateTitle")}
            body={t("regenerateBody")}
            confirm={t("regenerateConfirm")}
            hasPassword={hasPassword}
            action={regenerateBackupCodesAction}
            onSuccess={(state) => {
              setCodes(state.backupCodes ?? []);
              setPhase("codes");
            }}
          />
          <PasswordDialog
            danger
            trigger={
              <Button type="button" variant="outline" className={DANGER_BUTTON_CLASS} {...lock}>
                <ShieldOff aria-hidden />
                {t("turnOff")}
              </Button>
            }
            title={t("turnOffTitle")}
            body={required ? t("turnOffBodyRequired") : t("turnOffBody")}
            confirm={t("turnOffConfirm")}
            hasPassword={hasPassword}
            action={disableTwoFactorAction}
            onSuccess={() => {
              setPhase("off");
              router.refresh();
            }}
          />
        </div>
        {reason}
      </ConfigSection>
    );
  }

  if (phase === "scan" && setup.totpUri) {
    const confirm = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      run(confirmTwoFactorAction, new FormData(event.currentTarget), () => setPhase("codes"));
    };
    return (
      <ConfigSection id="two-factor-heading" title={t("scanTitle")} description={t("scanDescription")}>
        <div className="flex flex-col gap-4 medium:flex-row medium:items-start">
          <QrCode value={setup.totpUri} label={t("qrLabel")} />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">{t("manualLabel")}</span>
            <code data-testid="totp-key" className="text-sm break-all select-all">{manualKey(setup.totpUri)}</code>
          </div>
        </div>
        <form onSubmit={confirm} className="flex flex-col gap-4">
          <FormField label={t("code")} htmlFor="totp-code" error={st(refused.fieldErrors?.code)}>
            <Input id="totp-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="h-8 max-w-40" />
          </FormField>
          <Refusal state={refused} />
          <div className="flex gap-2">
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {pending ? t("pending") : t("turnOn")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                clear();
                setPhase("off");
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </form>
      </ConfigSection>
    );
  }

  return (
    <ConfigSection id="two-factor-heading" title={t("title")} description={t("descriptionOff")}>
      {phase === "password" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            begin(new FormData(event.currentTarget));
          }}
          className="flex flex-col gap-4"
        >
          <PasswordField id="setup-password" error={refused.fieldErrors?.password} />
          <Refusal state={refused} />
          <div className="flex gap-2">
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {pending ? t("pending") : t("continue")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                clear();
                setPhase("off");
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          <Button type="button" variant="outline" className="self-start" disabled={pending} onClick={() => (hasPassword ? setPhase("password") : begin(new FormData()))} {...lock}>
            {pending && <Spinner />}
            {t("start")}
          </Button>
          {reason}
          <Refusal state={refused} />
        </div>
      )}
    </ConfigSection>
  );
}
