import type { QueryClient } from "@tanstack/react-query";
import { useSuspenseQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Outlet,
	useRouter,
} from "@tanstack/react-router";
import { SearchX } from "lucide-react";
import { AppShell } from "./components/app-shell";
import { ErrorState } from "./components/error-state";
import { PageHeader } from "./components/page-header";
import { EmptyState } from "./components/ui/empty-state";
import { Spinner } from "./components/ui/spinner";
import { infoQuery, schemasQuery } from "./lib/queries";
import { OverviewPage } from "./pages/overview";
import { SchemaPage } from "./pages/schema";

function RootError({ error }: { error: unknown }) {
	const router = useRouter();
	return (
		<div className="grid min-h-svh place-items-center">
			<ErrorState error={error} onRetry={() => void router.invalidate()} />
		</div>
	);
}

function RootLayout() {
	const { data: info } = useSuspenseQuery(infoQuery);
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	return (
		<AppShell info={info} schemas={schemas}>
			<Outlet />
		</AppShell>
	);
}

/** The shell needs the connection info and the schemas, every page has both */
const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
	loader: ({ context }) =>
		Promise.all([
			context.queryClient.ensureQueryData(infoQuery),
			context.queryClient.ensureQueryData(schemasQuery),
		]),
	component: RootLayout,
	errorComponent: RootError,
	pendingComponent: () => (
		<div className="grid min-h-svh place-items-center">
			<Spinner className="size-5 text-muted-foreground" />
		</div>
	),
	notFoundComponent: () => (
		<>
			<PageHeader title="Not found" />
			<EmptyState icon={<SearchX />} title="This page does not exist" />
		</>
	),
});

const overviewRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: OverviewPage,
});

const schemaRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model",
	component: function SchemaRoute() {
		return <SchemaPage model={schemaRoute.useParams().model} />;
	},
});

export function createAppRouter(queryClient: QueryClient) {
	return createRouter({
		routeTree: rootRoute.addChildren([overviewRoute, schemaRoute]),
		context: { queryClient },
		scrollRestoration: true,
	});
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
}
