import { Check, Copy } from "lucide-react";
import * as React from "react";
import { cn } from "../lib/cn";

export function CopyButton({
	text,
	label = "Copy",
	className,
}: {
	text: string;
	label?: string;
	className?: string;
}) {
	const [copied, setCopied] = React.useState(false);
	React.useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1500);
		return () => clearTimeout(timer);
	}, [copied]);
	const Icon = copied ? Check : Copy;
	return (
		<button
			type="button"
			aria-label={copied ? "Copied" : label}
			title={label}
			onClick={() => {
				navigator.clipboard.writeText(text).then(
					() => setCopied(true),
					() => undefined,
				);
			}}
			className={cn(
				"inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40",
				copied && "text-success hover:text-success",
				className,
			)}
		>
			<Icon className="size-3.5" />
		</button>
	);
}
