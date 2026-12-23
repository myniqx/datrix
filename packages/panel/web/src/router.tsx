import type { QueryClient } from "@tanstack/react-query";
import { useSuspenseQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Outlet,
	useRouter,
} from "@tanstack/react-router";
import { AppShell } from "./components/app-shell";
import { ErrorState } from "./components/error-state";
import { Spinner } from "./components/ui/spinner";
import { infoQuery, schemasQuery } from "./lib/queries";
import { parseSearch } from "./lib/view";
import { DoctorPage } from "./pages/doctor";
import { MigratePage } from "./pages/migrate";
import { NewSchemaPage } from "./pages/new-schema";
import { NotFound } from "./pages/not-found";
import { OverviewPage } from "./pages/overview";
import { EditRecordPage, NewRecordPage } from "./pages/record-form";
import { RecordPage } from "./pages/record";
import { RecordsPage } from "./pages/records";
import { StructurePage } from "./pages/structure";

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
	notFoundComponent: () => <NotFound title="This page does not exist" />,
});

const overviewRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: OverviewPage,
});

const migrateRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/migrate",
	/** The schema that was just created */
	validateSearch: (search): { created?: string } =>
		typeof search["created"] === "string" ? { created: search["created"] } : {},
	component: function MigrateRoute() {
		return <MigratePage created={migrateRoute.useSearch().created} />;
	},
});

const newSchemaRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/new-schema",
	component: NewSchemaPage,
});

const doctorRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/doctor",
	component: DoctorPage,
});

const recordsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model",
	validateSearch: parseSearch,
	component: function RecordsRoute() {
		const { model } = recordsRoute.useParams();
		const navigate = recordsRoute.useNavigate();
		return (
			<RecordsPage
				// Nothing of one table is kept when another one is opened
				key={model}
				model={model}
				search={recordsRoute.useSearch()}
				onSearch={(search) => void navigate({ search })}
			/>
		);
	},
});

/** Ids are numbers or UUIDs, so fixed names next to `$id` cannot collide */
const structureRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model/structure",
	component: function StructureRoute() {
		return <StructurePage model={structureRoute.useParams().model} />;
	},
});

const newRecordRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model/new",
	component: function NewRecordRoute() {
		const { model } = newRecordRoute.useParams();
		return <NewRecordPage key={model} model={model} />;
	},
});

const editRecordRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model/$id/edit",
	component: function EditRecordRoute() {
		const { model, id } = editRecordRoute.useParams();
		return <EditRecordPage key={`${model}/${id}`} model={model} id={id} />;
	},
});

const recordRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/data/$model/$id",
	component: function RecordRoute() {
		const { model, id } = recordRoute.useParams();
		return <RecordPage key={`${model}/${id}`} model={model} id={id} />;
	},
});

export function createAppRouter(queryClient: QueryClient) {
	return createRouter({
		routeTree: rootRoute.addChildren([
			overviewRoute,
			migrateRoute,
			newSchemaRoute,
			doctorRoute,
			recordsRoute,
			structureRoute,
			newRecordRoute,
			editRecordRoute,
			recordRoute,
		]),
		context: { queryClient },
		scrollRestoration: true,
	});
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
}
