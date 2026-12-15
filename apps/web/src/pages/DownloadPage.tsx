import { useDesktopLatest } from "@agenteschat/client";
import { formatBytes } from "@agenteschat/client/lib/files";
import { downloadHref } from "@agenteschat/client/lib/machines";
import { Button, Icon, Logo, Segmented } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBuildName } from "@/components/devices/parts";
import { buildTarget, INSTALL_SYSTEMS, InstallSteps, type InstallSystem } from "@/components/install/guide";
import { LanguageSelect } from "@/components/LanguageSelect";
import { DownloadSky } from "@/components/Sky";
import { SourceCodeFooter } from "@/components/SourceCodeLink";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { useDocumentTitle } from "@/lib/desktop";
import { detectPhone, type PhoneSystem } from "@/lib/phone-apps";
import { MobileDownload } from "./MobileDownload";

type Platform = InstallSystem | PhoneSystem;
export function DownloadPage({ initial, initialArm }: { initial?: Platform; initialArm?: boolean }) {
  const { t, i18n } = useTranslation();
  const here = useDesktopHere();
  const buildName = useBuildName();
  const [picked, setPicked] = useState<Platform | undefined>(
    () => initial ?? detectPhone(navigator.userAgent, navigator.maxTouchPoints),
  );
  const [armPicked, setArmPicked] = useState<boolean | undefined>(initialArm);
  const hereSystem: InstallSystem = here?.target === "darwin" ? "mac" : (here?.target ?? "mac");
  const phone = picked === "ios" || picked === "android" ? picked : undefined;
  const system = picked === "ios" || picked === "android" ? hereSystem : (picked ?? hereSystem);
  const arm = system !== "mac" && (armPicked ?? (system === hereSystem && here?.arch === "aarch64"));
  const target = buildTarget({ system, arm });
  const build = useDesktopLatest(target.target, target.arch);
  const release = build.data ?? null;
  const name = buildName({ target: target.target, arm });
  const hero = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const tag = document.createElement("meta");
    tag.name = "robots";
    tag.content = "noindex";
    document.head.append(tag);
    return () => tag.remove();
  }, []);
  useDocumentTitle(t("install.page.docTitle"));
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="dlp">
      <DownloadSky clear={() => [...(bar.current?.children ?? []), hero.current]} />
      <header className="dlp__bar" ref={bar}>
        <Link to="/" aria-label={t("legal.home")}>
          {/* The language and "Open agentes.chat" keep one line beside it on a phone. */}
          <Logo size={24} compact />
        </Link>
        <span className="dlp__bar-end">
          <LanguageSelect signedIn={false} align="end" />
          <Button asChild size="sm">
            <Link to="/">{t("install.page.open")}</Link>
          </Button>
        </span>
      </header>
      <main className="dlp__main">
        <div className="dlp__platforms">
          <Segmented
            label={t("install.page.system")}
            value={picked ?? hereSystem}
            onValueChange={(s: Platform) => {
              setPicked(s);
              setArmPicked(undefined);
            }}
            options={[
              { value: "android" as const, label: t("appsDownload.android") },
              { value: "ios" as const, label: t("appsDownload.ios") },
              ...INSTALL_SYSTEMS.map((s) => ({
                value: s,
                label: t(`machines.os.${buildTarget({ system: s, arm: false }).target}`),
              })),
            ]}
          />
        </div>
        <section className="dlp__hero" ref={hero}>
          <img className="dlp__icon" src="/icon-512.png" alt="" />
          <div>
            <h1 className="dlp__title">
              {t("install.page.title")}
              <span className="dlp__beta">
                <Icon name="bolt" size={14} />
                {t("install.page.beta")}
              </span>
            </h1>
            <p>{phone ? t("appsDownload.phoneText") : t("install.page.text")}</p>
          </div>
          {!phone && (
            <div className="dlp__get">
              {release ? (
                <>
                  <Button asChild size="lg" variant="primary">
                    <a href={downloadHref(release.url, origin)} download>
                      <Icon name="download" />
                      {t("devices.downloadFor", { system: name })}
                    </a>
                  </Button>
                  <small>
                    {release.size
                      ? t("install.page.versionSize", {
                          version: release.version,
                          size: formatBytes(i18n.language, release.size),
                        })
                      : t("install.page.version", { version: release.version })}
                  </small>
                </>
              ) : build.isPending ? (
                <Button size="lg" variant="primary" icon="download" loading disabled>
                  {t("devices.downloadFor", { system: name })}
                </Button>
              ) : (
                <p className="dlp__get-note">
                  {build.isError ? t("install.page.unavailable") : t("install.page.soon", { system: name })}
                </p>
              )}
              {system !== "mac" && (
                <button type="button" className="ac-link dlp__arch" onClick={() => setArmPicked(!arm)}>
                  {arm ? t("install.page.useX64") : t("install.page.useArm")}
                </button>
              )}
            </div>
          )}
        </section>
        {phone ? (
          <MobileDownload system={phone} />
        ) : (
          <>
            {release && (
              <div>
                {new Date(release.publishedAt).toLocaleDateString(i18n.language, { dateStyle: "long" })}
                {release.notes && (
                  <details>
                    <summary>{t("appsDownload.notes")}</summary>
                    <p>{release.notes}</p>
                  </details>
                )}
              </div>
            )}
            {/* What Mac and Windows ask the first time, said for the system picked: Linux asks nothing of the kind. */}
            {system !== "linux" && (
              <section className="dlp__why" aria-labelledby="dlp-why">
                <h2 id="dlp-why">{t("install.page.whyTitle")}</h2>
                <p>{t(system === "mac" ? "install.page.whyMac" : "install.page.whyWindows")}</p>
                <ul className="dlp__marks">
                  <li className="ac-iconline">
                    <Icon name="check" size={16} />
                    {t("install.page.openSource")}
                  </li>
                  <li className="ac-iconline">
                    <Icon name="check" size={16} />
                    {t("install.page.onlyHere")}
                  </li>
                  <li className="ac-iconline">
                    <Icon name="check" size={16} />
                    {t("install.page.signedUpdates")}
                  </li>
                </ul>
              </section>
            )}

            <section aria-labelledby="dlp-steps">
              <div className="dlp__guide-head">
                <h2 id="dlp-steps">{t("install.page.installOn", { system: name })}</h2>
              </div>
              <InstallSteps key={`${system}-${arm}`} build={{ system, arm }} release={release} />
            </section>
          </>
        )}
        <SourceCodeFooter />
      </main>
    </div>
  );
}
