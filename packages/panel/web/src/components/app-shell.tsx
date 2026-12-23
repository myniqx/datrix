import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	ChevronRight,
	DatabaseZap,
	LayoutDashboard,
	type LucideIcon,
	Menu,
	Plus,
	Stethoscope,
	Table2,
} from "lucide-react";
import * as React from "react";
import type { PanelInfo, PanelSchema } from "../../../src/shared/protocol";
import { cn } from "../lib/cn";
import { projectQuery } from "../lib/project";
import { groupSchemas } from "../lib/queries";
import { readStorage, writeStorage } from "../lib/storage";
import { statusQuery } from "../lib/structure";
import { ConnectionBadge } from "./connection-badge";
import { HeaderSlotProvider } from "./page-header";
import { ThemeMenu } from "./theme-menu";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetTitle } from "./ui/sheet";

const linkClass =
	"flex h-8 items-center gap-2.5 rounded-md px-2 font-medium text-[13px] text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 data-[status=active]:bg-sidebar-accent data-[status=active]:text-foreground data-[status=active]:[&>svg]:text-primary";
const sectionLabelClass =
	"flex h-6 w-full items-center gap-1 rounded-md px-2 font-medium text-[11px] text-muted-foreground uppercase tracking-wider outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30";

/** A menu section whose open state is remembered in the browser */
function NavGroup({
	id,
	label,
	defaultOpen,
	children,
}: {
	id: string;
	label: string;
	defaultOpen: boolean;
	children: React.ReactNode;
}) {
	const storageKey = `nav.${id}`;
	const [open, setOpen] = React.useState(() => {
		const stored = readStorage(storageKey);
		return stored === null ? defaultOpen : stored === "open";
	});
	const toggle = () => {
		writeStorage(storageKey, open ? "closed" : "open");
		setOpen(!open);
	};
	const contentId = `nav-${id}`;
	return (
		<div className="grid gap-0.5">
			<button
				type="button"
				className={sectionLabelClass}
				aria-expanded={open}
				aria-controls={contentId}
				onClick={toggle}
			>
				<span className="flex-1 text-left">{label}</span>
				<ChevronRight
					className={cn("size-3.5 transition-transform", open && "rotate-90")}
				/>
			</button>
			<div id={contentId} hidden={!open} className="grid gap-0.5">
				{children}
			</div>
		</div>
	);
}

function NavContent({
	icon: Icon,
	label,
}: {
	icon: LucideIcon;
	label: string;
}) {
	return (
		<>
			<Icon className="size-4 shrink-0 text-muted-foreground" />
			<span className="truncate">{label}</span>
		</>
	);
}

/** The status arrives later, nothing waits for it */
function MigrateLink({ onNavigate }: { onNavigate: (() => void) | undefined }) {
	const { data } = useQuery(statusQuery);
	return (
		<Link to="/migrate" onClick={onNavigate} className={linkClass}>
			<NavContent icon={DatabaseZap} label="Migrate" />
			{data?.pending && (
				<Badge variant="warning" dot className="ml-auto" data-testid="pending">
					Pending
				</Badge>
			)}
		</Link>
	);
}

function SchemaLinks({
	schemas,
	onNavigate,
}: {
	schemas: readonly PanelSchema[];
	onNavigate: (() => void) | undefined;
}) {
	return schemas.map((schema) => (
		<Link
			key={schema.name}
			to="/data/$model"
			params={{ model: schema.name }}
			onClick={onNavigate}
			className={linkClass}
			title={schema.name}
		>
			<NavContent icon={Table2} label={schema.name} />
		</Link>
	));
}

function SidebarBody({
	schemas,
	onNavigate,
}: {
	schemas: readonly PanelSchema[];
	onNavigate?: () => void;
}) {
	const groups = React.useMemo(() => groupSchemas(schemas), [schemas]);
	const { data: project } = useQuery(projectQuery);
	const canCreate = project !== undefined && project.config !== null;
	return (
		<>
			<div className="flex h-14 shrink-0 items-center gap-2.5 px-4">
				<img src="/favicon.svg" alt="" className="size-7 shrink-0" />
				<div className="grid leading-none">
					<span className="font-semibold text-[15px] tracking-tight">
						Datrix
					</span>
					<span className="mt-0.5 text-[11px] text-muted-foreground">
						Panel
					</span>
				</div>
			</div>
			<nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-2">
				<div className="grid gap-0.5">
					<Link to="/" onClick={onNavigate} className={linkClass}>
						<NavContent icon={LayoutDashboard} label="Overview" />
					</Link>
					<MigrateLink onNavigate={onNavigate} />
					<Link to="/doctor" onClick={onNavigate} className={linkClass}>
						<NavContent icon={Stethoscope} label="Doctor" />
					</Link>
				</div>
				{(groups.user.length > 0 || canCreate) && (
					<NavGroup id="schemas" label="Schemas" defaultOpen>
						<SchemaLinks schemas={groups.user} onNavigate={onNavigate} />
						{canCreate && (
							<Link to="/new-schema" onClick={onNavigate} className={linkClass}>
								<NavContent icon={Plus} label="New schema" />
							</Link>
						)}
					</NavGroup>
				)}
				{groups.system.length > 0 && (
					<NavGroup id="system" label="System" defaultOpen={false}>
						<SchemaLinks schemas={groups.system} onNavigate={onNavigate} />
					</NavGroup>
				)}
			</nav>
		</>
	);
}

export function AppShell({
	info,
	schemas,
	children,
}: {
	info: PanelInfo;
	schemas: readonly PanelSchema[];
	children: React.ReactNode;
}) {
	const [mobileOpen, setMobileOpen] = React.useState(false);
	const [titleSlot, setTitleSlot] = React.useState<HTMLDivElement | null>(null);

	return (
		<div className="flex min-h-svh bg-background">
			<aside className="sticky top-0 hidden h-svh w-60 shrink-0 flex-col border-sidebar-border border-r bg-sidebar md:flex">
				<SidebarBody schemas={schemas} />
			</aside>

			<Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
				<SheetContent
					side="left"
					className="w-64 bg-sidebar"
					aria-describedby={undefined}
				>
					<SheetTitle className="sr-only">Datrix Panel</SheetTitle>
					<SidebarBody
						schemas={schemas}
						onNavigate={() => setMobileOpen(false)}
					/>
				</SheetContent>
			</Sheet>

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur md:px-8">
					<Button
						variant="ghost"
						size="icon-sm"
						className="md:hidden"
						onClick={() => setMobileOpen(true)}
						aria-label="Menu"
					>
						<Menu />
					</Button>
					{/* PageHeader renders the title of the page here */}
					<div ref={setTitleSlot} className="min-w-0 flex-1" />
					<ConnectionBadge info={info} />
					<ThemeMenu />
				</header>
				<main className="mx-auto w-full max-w-[100rem] flex-1 px-4 py-8 md:px-8">
					<HeaderSlotProvider value={titleSlot}>{children}</HeaderSlotProvider>
				</main>
			</div>
		</div>
	);
}
