import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { prefetchDevice } from "@/lib/prefetch-pages";
import { SettingsPage } from "@/pages/SettingsPage";

/** Settings › Devices › one phone. */
export const Route = createFileRoute("/org/$orgId/settings_/devices/phones/$phoneId")({
  loader: (route) => prefetchDevice(route),
  component: function PhoneRoute() {
    const { phoneId } = Route.useParams();
    return (
      <Main>
        <SettingsPage section="devices" device={`phones/${phoneId}`} />
      </Main>
    );
  },
});
