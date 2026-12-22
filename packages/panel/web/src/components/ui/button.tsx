import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "../../lib/cn";
import { Spinner } from "./spinner";

export const buttonVariants = cva(
	"inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium text-sm outline-none transition-[color,background-color,border-color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				primary:
					"bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
				secondary:
					"bg-secondary text-secondary-foreground hover:bg-secondary/70 dark:hover:bg-secondary/80",
				outline:
					"border border-input bg-background shadow-xs hover:bg-accent dark:bg-input/20 dark:hover:bg-input/40",
				ghost: "hover:bg-accent hover:text-accent-foreground",
				destructive:
					"bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/40",
				link: "h-auto px-0 text-primary underline-offset-4 hover:underline",
			},
			size: {
				sm: "h-8 gap-1.5 px-3 text-[13px]",
				md: "h-9 px-4",
				lg: "h-10 px-5",
				icon: "size-9",
				"icon-sm": "size-8",
			},
		},
		defaultVariants: { variant: "primary", size: "md" },
	},
);

export type ButtonProps = React.ComponentProps<"button"> &
	VariantProps<typeof buttonVariants> & {
		/** Renders the child as the button, e.g. a router Link */
		asChild?: boolean;
		/** Shows a spinner and disables the button */
		loading?: boolean;
	};

export function Button({
	className,
	variant,
	size,
	asChild = false,
	loading = false,
	disabled,
	type = "button",
	children,
	...props
}: ButtonProps) {
	const Comp = asChild ? Slot.Root : "button";
	return (
		<Comp
			data-slot="button"
			// The browser's default is "submit", inside a form
			{...(!asChild && { type })}
			className={cn(buttonVariants({ variant, size }), className)}
			disabled={disabled || loading}
			aria-busy={loading || undefined}
			{...props}
		>
			{asChild ? (
				children
			) : (
				<>
					{loading && <Spinner />}
					{children}
				</>
			)}
		</Comp>
	);
}
