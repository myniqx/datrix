import type * as React from "react";
import { cn } from "../../lib/cn";

export type EmptyStateProps = Omit<React.ComponentProps<"div">, "title"> & {
	icon?: React.ReactNode;
	title: React.ReactNode;
	description?: React.ReactNode;
	action?: React.ReactNode;
};

export function EmptyState({
	icon,
	title,
	description,
	action,
	className,
	...props
}: EmptyStateProps) {
	return (
		<div
			data-slot="empty-state"
			className={cn(
				"flex flex-col items-center justify-center gap-3 px-6 py-12 text-center",
				className,
			)}
			{...props}
		>
			{icon && (
				<div className="flex size-10 items-center justify-center rounded-lg border bg-muted text-muted-foreground shadow-xs [&_svg]:size-5">
					{icon}
				</div>
			)}
			<div className="grid gap-1">
				<p className="font-medium text-sm">{title}</p>
				{description && (
					<p className="max-w-sm text-muted-foreground text-sm">
						{description}
					</p>
				)}
			</div>
			{action && <div className="mt-1 flex gap-2">{action}</div>}
		</div>
	);
}
