import { Avatar, type AvatarProps, cx, LogoMark, workspaceSky } from "@agenteschat/ui";
import { hasLightInk } from "@agenteschat/ui/org-logo";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

/** My face as this workspace shows it: my photo, else my initials. */
export function MyFace(props: Omit<AvatarProps, "name" | "imageUrl">) {
  const { org, me } = useOrg();
  const photo = useDirectory(org.id).memberById.get(me.user.id)?.image ?? me.user.image;
  return <Avatar {...props} name={me.user.name} imageUrl={photo} />;
}

/**
 * The workspace's mark: its logo when there is one, else the agent mark. `accent`: that workspace's own (null: none),
 * for a list that shows several; absent, the mark takes the active workspace's.
 */
export function OrgMark({
  logo,
  accent,
  size = 28,
  className,
}: {
  logo?: string | null;
  accent?: string | null;
  size?: number;
  className?: string;
}) {
  if (logo) {
    return (
      <img
        className={cx("org-mark", className)}
        src={logo}
        alt=""
        width={size}
        height={size}
        data-ink={hasLightInk(logo) ? "light" : undefined}
      />
    );
  }
  return (
    <LogoMark className={className} size={size} {...(accent !== undefined ? { sky: workspaceSky(accent) } : {})} />
  );
}
