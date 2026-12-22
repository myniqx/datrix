import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/cn";

const alertVariants = cva(
	"relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-lg border px-3.5 py-3 text-sm has-[>svg]:grid-cols-[1rem_1fr] has-[>svg]:gap-x-2.5 [&>svg]:size-4 [&>svg]:translate-y-0.5",
	{
		variants: {
			variant: {
				info: "bg-card text-card-foreground [&>svg]:text-primary",
				success: "border-success/30 bg-success/8 [&>svg]:text-success",
				warning: "border-warning/35 bg-warning/10 [&>svg]:text-warning",
				destructive:
					"border-destructive/30 bg-destructive/8 text-destructive [&>svg]:text-destructive",
			},
		},
		defaultVariants: { variant: "info" },
	},
);

export type AlertProps = React.ComponentProps<"div"> &
	VariantProps<typeof alertVariants>;

export function Alert({ className, variant, ...props }: AlertProps) {
	return (
		<div
			data-slot="alert"
			role="alert"
			className={cn(alertVariants({ variant }), className)}
			{...props}
		/>
	);
}

export function AlertTitle({
	className,
	...props
}: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="alert-title"
			className={cn("col-start-2 font-medium", className)}
			{...props}
		/>
	);
}

export function AlertDescription({
	className,
	...props
}: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="alert-description"
			className={cn("col-start-2 text-[13px] opacity-90", className)}
			{...props}
		/>
	);
}
