import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/cn";

export const badgeVariants = cva(
	"inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 font-medium text-xs [&>svg]:size-3",
	{
		variants: {
			variant: {
				neutral: "border-border bg-muted text-muted-foreground",
				primary: "border-primary/20 bg-primary/10 text-primary",
				success: "border-success/25 bg-success/10 text-success",
				warning: "border-warning/30 bg-warning/12 text-warning",
				destructive: "border-destructive/25 bg-destructive/10 text-destructive",
				outline: "border-border text-foreground",
			},
		},
		defaultVariants: { variant: "neutral" },
	},
);

export type BadgeProps = React.ComponentProps<"span"> &
	VariantProps<typeof badgeVariants> & {
		/** Small colored dot before the text */
		dot?: boolean;
	};

export function Badge({
	className,
	variant,
	dot = false,
	children,
	...props
}: BadgeProps) {
	return (
		<span
			data-slot="badge"
			className={cn(badgeVariants({ variant }), className)}
			{...props}
		>
			{dot && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
			{children}
		</span>
	);
}
