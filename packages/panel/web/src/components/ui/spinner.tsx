import { LoaderCircle } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/cn";

export function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
	return (
		<LoaderCircle
			role="status"
			aria-label="Loading"
			className={cn("size-4 animate-spin", className)}
			{...props}
		/>
	);
}
