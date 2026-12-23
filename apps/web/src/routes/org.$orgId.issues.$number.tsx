import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { taskSearch } from "@/lib/open-param";
import { prefetchTask } from "@/lib/prefetch-pages";
import { IssuePage } from "@/pages/IssuePage";

/** One issue. `?m=<message>`: its conversation open at that message (a notice, a link). */
export const Route = createFileRoute("/org/$orgId/issues/$number")({
  validateSearch: taskSearch,
  loader: (route) => prefetchTask(route, Number(route.params.number)),
  component: function Page() {
    const { number } = Route.useParams();
    return (
      <Main>
        <IssuePage key={number} number={Number(number)} />
      </Main>
    );
  },
});
