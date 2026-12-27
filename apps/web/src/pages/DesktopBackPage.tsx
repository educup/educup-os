import { useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AuthSays, AuthShell } from "@/components/AuthLayout";
import { OpenAppButton, useBackToApp } from "@/components/BackToApp";
import { APP_FRONT_LINK, desktopLinkIn } from "@/lib/desktop";

/**
 * In the browser, after a round trip the desktop app's window started there (a connector's sign-in, a mailbox): the
 * server lands here with the app's link in the fragment (packages/engine oauth-return.ts), so the tab says where the
 * person went and keeps a way back, instead of standing on the provider's last page. Only the app's own links. With no
 * link, the request is gone: the way back is the app itself, brought forward to start again.
 */
export function DesktopBackPage() {
  const { t } = useTranslation();
  const link = desktopLinkIn(useLocation({ select: (l) => l.hash }));
  useBackToApp(link);
  return (
    <AuthShell>
      <div className="auth__form">
        <AuthSays
          title={t(link ? "auth.desktop.back" : "auth.desktop.expired")}
          lead={!link && t("auth.desktop.refusedLead")}
          expression={link ? "happy" : undefined}
        />
        <div className="auth__step">
          <OpenAppButton link={link ?? APP_FRONT_LINK} />
        </div>
      </div>
    </AuthShell>
  );
}
