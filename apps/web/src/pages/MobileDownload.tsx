import { Button, QrCode } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { distribution, type PhoneSystem } from "@/lib/phone-apps";

function Step({ href, label }: { href: string; label: string }) {
  const { t } = useTranslation();
  const key = `os.download.visited.${href}`;
  const [visited, setVisited] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  return (
    <li>
      <Button asChild>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            setVisited(true);
            try {
              localStorage.setItem(key, "1");
            } catch {
              /* Private browsing */
            }
          }}
        >
          {label}
        </a>
      </Button>
      {visited && <small>{t("appsDownload.visited")}</small>}
    </li>
  );
}
export function MobileDownload({ system }: { system: PhoneSystem }) {
  const { t } = useTranslation();
  const apple = distribution.unlisted || distribution.testFlight;
  return (
    <section className="dlp__why dlp__mobile">
      <div>
        <h2>{t("install.page.installOn", { system: t(`appsDownload.${system}`) })}</h2>
        <p>{t("appsDownload.membership")}</p>
        {system === "android" ? (
          distribution.playReady ? (
            <>
              <ol>
                <Step href={distribution.group} label={t("appsDownload.join")} />
                <Step href="https://play.google.com/apps/testing/io.educup.os" label={t("appsDownload.optIn")} />
                <Step
                  href="https://play.google.com/store/apps/details?id=io.educup.os"
                  label={t("appsDownload.installPlay")}
                />
              </ol>
              <p>{t("appsDownload.helpPlay")}</p>
            </>
          ) : (
            <>
              <ol>
                <Step href={distribution.group} label={t("appsDownload.join")} />
              </ol>
              <p>{t("appsDownload.pendingPlay")}</p>
            </>
          )
        ) : apple ? (
          <Button asChild>
            <a href={apple} target="_blank" rel="noopener noreferrer">
              {distribution.unlisted ? t("openOnPhone.appStore") : t("appsDownload.testFlight")}
            </a>
          </Button>
        ) : (
          <p>{t("appsDownload.pendingApple")}</p>
        )}
        <Button asChild variant="primary">
          <a href="/">{t("install.page.open")}</a>
        </Button>
      </div>
      <figure>
        <QrCode text={`${window.location.origin}/download?system=${system}`} label={t("appsDownload.scan")} />
        <figcaption>{t("appsDownload.scan")}</figcaption>
      </figure>
    </section>
  );
}
