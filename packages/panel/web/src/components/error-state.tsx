import { PlugZap, TriangleAlert } from "lucide-react";
import { ConnectionError, DatrixRpcError } from "../lib/client";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";

const code = (text: string) => (
	<code className="font-mono text-foreground">{text}</code>
);

/** An error that leaves nothing else to show */
export function ErrorState({
	error,
	onRetry,
}: {
	error: unknown;
	onRetry: () => void;
}) {
	const action = (
		<Button variant="outline" size="sm" onClick={onRetry}>
			Try again
		</Button>
	);
	if (error instanceof DatrixRpcError && error.status === 401) {
		return (
			<EmptyState
				icon={<PlugZap />}
				title="This link is no longer valid"
				description={
					<>
						Every run of {code("datrix panel")} has its own link. Open the one
						printed in the terminal.
					</>
				}
			/>
		);
	}
	if (error instanceof ConnectionError) {
		return (
			<EmptyState
				icon={<PlugZap />}
				title="The panel is not running"
				description={<>Start it again with {code("datrix panel")}.</>}
				action={action}
			/>
		);
	}
	return (
		<EmptyState
			icon={<TriangleAlert />}
			title="Something went wrong"
			description={error instanceof Error ? error.message : String(error)}
			action={action}
		/>
	);
}
