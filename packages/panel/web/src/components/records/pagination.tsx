import {
	ChevronLeft,
	ChevronRight,
	ChevronsLeft,
	ChevronsRight,
} from "lucide-react";
import type * as React from "react";
import { formatCount } from "../../lib/format";
import { Button } from "../ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

export function PageButton({
	label,
	disabled,
	onClick,
	children,
}: {
	label: string;
	disabled: boolean;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<Button
			variant="outline"
			size="icon-sm"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</Button>
	);
}

export type Total =
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly onRetry: () => void }
	| { readonly status: "ready"; readonly count: number };

function TotalText({ total }: { total: Total }) {
	if (total.status === "loading") {
		return <span className="animate-pulse">counting…</span>;
	}
	if (total.status === "ready") return formatCount(total.count);
	return (
		<button
			type="button"
			className="cursor-pointer text-destructive underline-offset-4 hover:underline"
			onClick={total.onRetry}
		>
			unknown, count again
		</button>
	);
}

/** Works before the total is known; only the last page needs it */
export function Pagination({
	page,
	size,
	sizes,
	shown,
	hasNext,
	total,
	onPage,
	onSize,
}: {
	page: number;
	size: number;
	sizes: readonly number[];
	/** Number of rows on this page */
	shown: number;
	hasNext: boolean;
	total: Total;
	onPage: (page: number) => void;
	onSize: (size: number) => void;
}) {
	const first = (page - 1) * size + 1;
	const lastPage =
		total.status === "ready"
			? Math.max(1, Math.ceil(total.count / size))
			: undefined;
	return (
		<div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-muted-foreground text-xs">
			<p className="tabular-nums" data-testid="range">
				{shown > 0 && (
					<>
						<span className="text-foreground">
							{formatCount(first)}–{formatCount(first + shown - 1)}
						</span>{" "}
						of{" "}
					</>
				)}
				<TotalText total={total} />
				{shown === 0 && total.status === "ready" && " records"}
			</p>
			<div className="flex items-center gap-2">
				<Select
					value={String(size)}
					onValueChange={(value) => onSize(Number(value))}
				>
					<SelectTrigger
						className="h-8 w-auto text-xs"
						aria-label="Records per page"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{sizes.map((item) => (
							<SelectItem key={item} value={String(item)}>
								{item} per page
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<div className="flex items-center gap-1">
					<PageButton
						label="First page"
						disabled={page === 1}
						onClick={() => onPage(1)}
					>
						<ChevronsLeft />
					</PageButton>
					<PageButton
						label="Previous page"
						disabled={page === 1}
						onClick={() => onPage(page - 1)}
					>
						<ChevronLeft />
					</PageButton>
					<PageButton
						label="Next page"
						disabled={!hasNext}
						onClick={() => onPage(page + 1)}
					>
						<ChevronRight />
					</PageButton>
					<PageButton
						label="Last page"
						disabled={lastPage === undefined || lastPage <= page}
						onClick={() => lastPage !== undefined && onPage(lastPage)}
					>
						<ChevronsRight />
					</PageButton>
				</div>
			</div>
		</div>
	);
}
