"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Unplug,
  XCircle,
} from "lucide-react";
import {
  checkViraConnectionAction,
  connectViraAction,
  disconnectViraAction,
  pollViraStatusAction,
  rotateViraKeyAction,
  updateViraSettingsAction,
} from "@/app/actions/settings/vira";
import {
  VIRA_MAX_APPROVAL_MINUTES,
  VIRA_MIN_APPROVAL_MINUTES,
  VIRA_POLL_INTERVAL_MS,
  VIRA_POLL_MAX_MS,
  type ViraChatLanguage,
} from "@/lib/vira/config";
import type { ViraPublicConnectionState } from "@/lib/vira/connection";
import type { ViraServiceError } from "@/lib/vira/connect-service";
import { formatDisplayDateTime } from "@/lib/date-only";
import { TombolBantuan } from "@/components/bantuan/TombolBantuan";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type Props = {
  initialState: ViraPublicConnectionState;
};

type ActivePanel = "none" | "reconnect" | "rotate";

export function ViraSettingsClient({ initialState }: Props) {
  const locale = useLocale() as "id" | "en";
  const t = useTranslations("settings.vira");
  const tCommon = useTranslations("common");

  const [state, setState] = useState<ViraPublicConnectionState>(initialState);
  const [polling, setPolling] = useState<boolean>(
    initialState.hasPending && initialState.lastCheck?.status === "checking",
  );
  const [pollTimedOut, setPollTimedOut] = useState(false);

  // Connect / Reconnect form inputs — cleared after every attempt.
  const [code, setCode] = useState("");
  const [connectPassword, setConnectPassword] = useState("");
  const [submittingConnect, setSubmittingConnect] = useState(false);

  // Connected panels
  const [activePanel, setActivePanel] = useState<ActivePanel>("none");
  const [rotatePassword, setRotatePassword] = useState("");
  const [rotating, setRotating] = useState(false);

  // Check connection
  const [checking, setChecking] = useState(false);

  // Settings form
  const [chatLanguage, setChatLanguage] = useState<ViraChatLanguage>(
    initialState.settings.chatLanguage,
  );
  const [approvalMinutes, setApprovalMinutes] = useState<string>(
    String(initialState.settings.approvalMinutes),
  );
  const [settingsPassword, setSettingsPassword] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

  // Disconnect dialog
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnectPassword, setDisconnectPassword] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectManualWarning, setDisconnectManualWarning] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStartedAtRef = useRef<number>(0);

  const formatError = useCallback(
    (error: ViraServiceError, retryAfterSeconds?: number): string => {
      if (error === "password_rate_limited") {
        return t("err.password_rate_limited", {
          seconds: retryAfterSeconds ?? 60,
        });
      }
      return t(`err.${error}`);
    },
    [t],
  );

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPolling(false);
  }, []);

  const startPolling = useCallback(() => {
    stopPolling();
    setPollTimedOut(false);
    setPolling(true);
    pollStartedAtRef.current = Date.now();

    const tick = async () => {
      if (Date.now() - pollStartedAtRef.current >= VIRA_POLL_MAX_MS) {
        stopPolling();
        setPollTimedOut(true);
        return;
      }
      try {
        const res = await pollViraStatusAction();
        if (!res.ok) {
          stopPolling();
          setErrorMsg(formatError(res.error, res.retryAfterSeconds));
          return;
        }
        setState(res.state);
        if (res.promoted) {
          setChatLanguage(res.state.settings.chatLanguage);
          setApprovalMinutes(String(res.state.settings.approvalMinutes));
          setActivePanel("none");
          toast.success(t("connectedToast"));
          stopPolling();
          return;
        }
        if (res.status === "connected" || res.status === "failed") {
          stopPolling();
          if (res.status === "connected") {
            toast.success(t("checkPassedToast"));
          }
          return;
        }
      } catch {
        stopPolling();
        setErrorMsg(t("err.unreachable"));
        return;
      }
      pollTimerRef.current = setTimeout(() => {
        void tick();
      }, VIRA_POLL_INTERVAL_MS);
    };

    pollTimerRef.current = setTimeout(() => {
      void tick();
    }, VIRA_POLL_INTERVAL_MS);
  }, [formatError, stopPolling, t]);

  useEffect(() => {
    if (initialState.hasPending && initialState.lastCheck?.status === "checking") {
      startPolling();
    }
    return () => {
      if (pollTimerRef.current !== null) {
        clearTimeout(pollTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount if already checking
  }, []);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setDisconnectManualWarning(false);
    setSubmittingConnect(true);
    const submittedCode = code;
    const submittedPassword = connectPassword;
    // Always clear code and password fields after every attempt.
    setCode("");
    setConnectPassword("");
    try {
      const res = await connectViraAction({ code: submittedCode, password: submittedPassword });
      if (!res.ok) {
        setErrorMsg(formatError(res.error, res.retryAfterSeconds));
        return;
      }
      setState(res.state);
      if (res.completeAccepted) {
        startPolling();
      } else {
        setErrorMsg(t("err.unreachable"));
      }
    } catch {
      setErrorMsg(t("err.unreachable"));
    } finally {
      setSubmittingConnect(false);
    }
  };

  const handleCheckConnection = async () => {
    setErrorMsg(null);
    setChecking(true);
    try {
      const res = await checkViraConnectionAction();
      if (!res.ok) {
        setErrorMsg(formatError(res.error, res.retryAfterSeconds));
        return;
      }
      setState(res.state);
      startPolling();
    } catch {
      setErrorMsg(t("err.unreachable"));
    } finally {
      setChecking(false);
    }
  };

  const handleRotateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setRotating(true);
    const submittedPassword = rotatePassword;
    setRotatePassword("");
    try {
      const res = await rotateViraKeyAction({ password: submittedPassword });
      if (!res.ok) {
        setErrorMsg(formatError(res.error, res.retryAfterSeconds));
        return;
      }
      setState(res.state);
      setActivePanel("none");
      if (res.completeAccepted) {
        startPolling();
      } else {
        setErrorMsg(t("err.unreachable"));
      }
    } catch {
      setErrorMsg(t("err.unreachable"));
    } finally {
      setRotating(false);
    }
  };

  const handleDisconnect = async () => {
    setErrorMsg(null);
    setDisconnecting(true);
    const submittedPassword = disconnectPassword;
    setDisconnectPassword("");
    try {
      const res = await disconnectViraAction({ password: submittedPassword });
      if (!res.ok) {
        setErrorMsg(formatError(res.error, res.retryAfterSeconds));
        return;
      }
      stopPolling();
      setState(res.state);
      setActivePanel("none");
      setDisconnectOpen(false);
      if (!res.viraNotified) {
        setDisconnectManualWarning(true);
      } else {
        toast.success(t("disconnectedToast"));
      }
    } catch {
      setErrorMsg(t("err.unreachable"));
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavingSettings(true);
    const submittedPassword = settingsPassword;
    setSettingsPassword("");
    try {
      const parsedMinutes = Number(approvalMinutes);
      const res = await updateViraSettingsAction({
        chatLanguage,
        approvalMinutes: parsedMinutes,
        password: submittedPassword,
      });
      if (!res.ok) {
        setErrorMsg(formatError(res.error, res.retryAfterSeconds));
        return;
      }
      setState(res.state);
      setChatLanguage(res.state.settings.chatLanguage);
      setApprovalMinutes(String(res.state.settings.approvalMinutes));
      toast.success(t("settingsSavedToast"));
    } catch {
      setErrorMsg(t("err.unreachable"));
    } finally {
      setSavingSettings(false);
    }
  };

  const checkLines = state.lastCheck?.lines ?? [];
  const checkStatus = state.lastCheck?.status ?? null;

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{t("title")}</h1>
        <TombolBantuan judul={t("title")} />
      </div>

      {!state.encryptionKeyConfigured && (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base text-destructive">
              <AlertTriangle className="h-5 w-5" />
              {t("encryptionKeyMissingTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-destructive">
            {t("err.encryption_key_missing")}
          </CardContent>
        </Card>
      )}

      {disconnectManualWarning && (
        <Card className="border-amber-500/50 bg-amber-500/5">
          <CardContent className="pt-4 text-sm">
            {t("disconnectManualViraWarning")}
          </CardContent>
        </Card>
      )}

      {errorMsg && (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardContent className="pt-4 text-sm text-destructive" role="alert">
            {errorMsg}
          </CardContent>
        </Card>
      )}

      {polling && (
        <Card>
          <CardContent className="pt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t("checkingInProgress")}</span>
          </CardContent>
        </Card>
      )}

      {pollTimedOut && (
        <Card className="border-amber-500/50 bg-amber-500/5">
          <CardContent className="pt-4 flex items-center justify-between gap-3 text-sm">
            <span>{t("checkTimedOut")}</span>
            <Button size="sm" variant="outline" onClick={handleCheckConnection} disabled={checking}>
              {t("checkAgain")}
            </Button>
          </CardContent>
        </Card>
      )}

      {!state.connected ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bot className="h-5 w-5" />
              {t("connectTitle")}
            </CardTitle>
            <CardDescription>{t("notConnectedSummary")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="list-decimal list-inside space-y-1 text-sm text-muted-foreground">
              <li>{t("step1")}</li>
              <li>{t("step2")}</li>
              <li>{t("step3")}</li>
            </ol>

            {state.hasPending && checkStatus === "failed" && (
              <div className="rounded-md border border-destructive/40 p-3 space-y-2">
                <p className="text-sm font-medium text-destructive">{t("lastCheckFailed")}</p>
                {checkLines.length > 0 && (
                  <ul className="space-y-1 text-sm">
                    {checkLines.map((line) => (
                      <li key={line.name} className="flex items-start gap-2">
                        {line.status === "ok" || line.status === "pass" ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                        ) : (
                          <XCircle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
                        )}
                        <span>
                          <span className="font-medium">{line.name}</span>
                          {" — "}
                          <span>{line.detail || line.status}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCheckConnection}
                  disabled={checking || polling}
                >
                  {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : t("checkAgain")}
                </Button>
              </div>
            )}

            <form onSubmit={handleConnect} className="space-y-4 max-w-md">
              <div className="space-y-2">
                <Label htmlFor="vira-connect-code">{t("codeLabel")}</Label>
                <Input
                  id="vira-connect-code"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="vc1_..."
                  disabled={!state.encryptionKeyConfigured || submittingConnect}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="vira-connect-password">{t("passwordLabel")}</Label>
                <Input
                  id="vira-connect-password"
                  type="password"
                  autoComplete="current-password"
                  value={connectPassword}
                  onChange={(e) => setConnectPassword(e.target.value)}
                  placeholder="••••••••"
                  disabled={!state.encryptionKeyConfigured || submittingConnect}
                />
              </div>
              <Button
                type="submit"
                disabled={
                  !state.encryptionKeyConfigured ||
                  submittingConnect ||
                  !code.trim() ||
                  !connectPassword
                }
              >
                {submittingConnect ? <Loader2 className="h-4 w-4 animate-spin" /> : t("connectButton")}
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Bot className="h-5 w-5" />
                  {state.appName}
                </CardTitle>
                <Badge variant={checkStatus === "failed" ? "destructive" : "secondary"}>
                  {t("connectedBadge")}
                </Badge>
              </div>
              <CardDescription>
                {state.connectedByName && state.connectedAt
                  ? t("connectedByWhen", {
                      name: state.connectedByName,
                      when: formatDisplayDateTime(state.connectedAt, locale),
                    })
                  : state.connectedAt
                    ? t("connectedWhen", {
                        when: formatDisplayDateTime(state.connectedAt, locale),
                      })
                    : t("connectedSummary")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {state.hasPending && checkStatus === "failed" && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm space-y-2">
                  <p className="font-medium">{t("pendingFailedOldStillWorks")}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleCheckConnection}
                    disabled={checking || polling}
                  >
                    {t("checkAgain")}
                  </Button>
                </div>
              )}

              {checkLines.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t("lastCheckTitle")}</p>
                  <ul className="space-y-1 text-sm">
                    {checkLines.map((line) => (
                      <li key={line.name} className="flex items-start gap-2">
                        {line.status === "ok" || line.status === "pass" ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                        ) : (
                          <XCircle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
                        )}
                        <span>
                          <span className="font-medium">{line.name}</span>
                          {" — "}
                          <span>{line.detail || line.status}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {state.lastCheck?.checkedAt && (
                    <p className="text-xs text-muted-foreground">
                      {t("checkedAt", {
                        when: formatDisplayDateTime(state.lastCheck.checkedAt, locale),
                      })}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCheckConnection}
                  disabled={checking || polling}
                >
                  {checking ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <RefreshCw className="h-4 w-4 mr-2" />
                      {t("checkConnection")}
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActivePanel(activePanel === "rotate" ? "none" : "rotate")}
                  disabled={polling}
                >
                  <KeyRound className="h-4 w-4 mr-2" />
                  {t("changeKey")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActivePanel(activePanel === "reconnect" ? "none" : "reconnect")}
                  disabled={polling}
                >
                  {t("reconnect")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    setDisconnectPassword("");
                    setDisconnectOpen(true);
                  }}
                >
                  <Unplug className="h-4 w-4 mr-2" />
                  {t("disconnect")}
                </Button>
              </div>

              {activePanel === "rotate" && (
                <form onSubmit={handleRotateKey} className="rounded-md border p-4 space-y-3 max-w-md">
                  <p className="text-sm font-medium">{t("changeKeyTitle")}</p>
                  <p className="text-xs text-muted-foreground">{t("changeKeyHint")}</p>
                  <div className="space-y-2">
                    <Label htmlFor="vira-rotate-password">{t("passwordLabel")}</Label>
                    <Input
                      id="vira-rotate-password"
                      type="password"
                      autoComplete="current-password"
                      value={rotatePassword}
                      onChange={(e) => setRotatePassword(e.target.value)}
                      placeholder="••••••••"
                      disabled={rotating}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" disabled={rotating || !rotatePassword}>
                      {rotating ? <Loader2 className="h-4 w-4 animate-spin" /> : t("changeKey")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setRotatePassword("");
                        setActivePanel("none");
                      }}
                    >
                      {tCommon("cancel")}
                    </Button>
                  </div>
                </form>
              )}

              {activePanel === "reconnect" && (
                <form onSubmit={handleConnect} className="rounded-md border p-4 space-y-3 max-w-md">
                  <p className="text-sm font-medium">{t("reconnectTitle")}</p>
                  <p className="text-xs text-muted-foreground">{t("reconnectHint")}</p>
                  <div className="space-y-2">
                    <Label htmlFor="vira-reconnect-code">{t("codeLabel")}</Label>
                    <Input
                      id="vira-reconnect-code"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="vc1_..."
                      disabled={submittingConnect}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="vira-reconnect-password">{t("passwordLabel")}</Label>
                    <Input
                      id="vira-reconnect-password"
                      type="password"
                      autoComplete="current-password"
                      value={connectPassword}
                      onChange={(e) => setConnectPassword(e.target.value)}
                      placeholder="••••••••"
                      disabled={submittingConnect}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="submit"
                      disabled={submittingConnect || !code.trim() || !connectPassword}
                    >
                      {submittingConnect ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        t("reconnect")
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setCode("");
                        setConnectPassword("");
                        setActivePanel("none");
                      }}
                    >
                      {tCommon("cancel")}
                    </Button>
                  </div>
                </form>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <SlidersHorizontal className="h-5 w-5" />
                {t("settingsTitle")}
              </CardTitle>
              <CardDescription>{t("settingsDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveSettings} className="space-y-4 max-w-md">
                <div className="space-y-2">
                  <Label htmlFor="vira-chat-language">{t("chatLanguageLabel")}</Label>
                  <Select
                    value={chatLanguage}
                    onValueChange={(v) => setChatLanguage(v as ViraChatLanguage)}
                    disabled={savingSettings}
                  >
                    <SelectTrigger id="vira-chat-language">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="id">{t("langId")}</SelectItem>
                      <SelectItem value="en">{t("langEn")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="vira-approval-minutes">{t("approvalMinutesLabel")}</Label>
                  <Input
                    id="vira-approval-minutes"
                    type="number"
                    min={VIRA_MIN_APPROVAL_MINUTES}
                    max={VIRA_MAX_APPROVAL_MINUTES}
                    step={1}
                    value={approvalMinutes}
                    onChange={(e) => setApprovalMinutes(e.target.value)}
                    disabled={savingSettings}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("approvalMinutesHint", {
                      min: VIRA_MIN_APPROVAL_MINUTES,
                      max: VIRA_MAX_APPROVAL_MINUTES,
                    })}
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="vira-settings-password">{t("passwordLabel")}</Label>
                  <Input
                    id="vira-settings-password"
                    type="password"
                    autoComplete="current-password"
                    value={settingsPassword}
                    onChange={(e) => setSettingsPassword(e.target.value)}
                    placeholder="••••••••"
                    disabled={savingSettings}
                  />
                </div>

                <Button type="submit" disabled={savingSettings || !settingsPassword}>
                  {savingSettings ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    t("saveSettings")
                  )}
                </Button>
              </form>
            </CardContent>
          </Card>
        </>
      )}

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(open) => {
          if (!disconnecting) {
            setDisconnectOpen(open);
            if (!open) setDisconnectPassword("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("disconnectConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("disconnectConfirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="vira-disconnect-password">{t("passwordLabel")}</Label>
            <Input
              id="vira-disconnect-password"
              type="password"
              autoComplete="current-password"
              value={disconnectPassword}
              onChange={(e) => setDisconnectPassword(e.target.value)}
              placeholder="••••••••"
              disabled={disconnecting}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnecting}>{tCommon("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={disconnecting || !disconnectPassword}
              onClick={(e) => {
                e.preventDefault();
                void handleDisconnect();
              }}
            >
              {disconnecting ? <Loader2 className="h-4 w-4 animate-spin" /> : t("disconnect")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
