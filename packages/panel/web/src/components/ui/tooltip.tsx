import { Tooltip as TooltipPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "../../lib/cn";

/** Once, at the root of the app */
export function TooltipProvider({
	delayDuration = 300,
	...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
	return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />;
}

export type TooltipProps = Omit<
	React.ComponentProps<typeof TooltipPrimitive.Content>,
	"content"
> & {
	content: React.ReactNode;
	children: React.ReactNode;
};

export function Tooltip({
	content,
	children,
	className,
	sideOffset = 6,
	...props
}: TooltipProps) {
	return (
		<TooltipPrimitive.Root>
			<TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
			<TooltipPrimitive.Portal>
				<TooltipPrimitive.Content
					data-slot="tooltip"
					sideOffset={sideOffset}
					className={cn(
						"fade-in-0 zoom-in-95 data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 z-50 animate-in rounded-md bg-foreground px-2 py-1 text-background text-xs data-[state=closed]:animate-out",
						className,
					)}
					{...props}
				>
					{content}
				</TooltipPrimitive.Content>
			</TooltipPrimitive.Portal>
		</TooltipPrimitive.Root>
	);
}
