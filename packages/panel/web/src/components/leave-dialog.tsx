import { useBlocker } from "@tanstack/react-router";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

/** Asks before a page with unfinished work is left */
export function LeaveDialog({
	blocked,
	title = "Leave without saving?",
	description = "The changes in this form will be lost.",
	stay = "Keep editing",
}: {
	blocked: () => boolean;
	title?: string;
	description?: string;
	stay?: string;
}) {
	const blocker = useBlocker({
		shouldBlockFn: blocked,
		enableBeforeUnload: blocked,
		withResolver: true,
	});
	return (
		<AlertDialog
			open={blocker.status === "blocked"}
			onOpenChange={(open) => {
				if (!open) blocker.reset?.();
			}}
		>
			<AlertDialogContent>
				<div className="grid gap-1.5">
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription className="text-muted-foreground text-sm">
						{description}
					</AlertDialogDescription>
				</div>
				<AlertDialogFooter>
					<AlertDialogCancel asChild>
						<Button variant="outline">{stay}</Button>
					</AlertDialogCancel>
					<Button variant="destructive" onClick={() => blocker.proceed?.()}>
						Leave
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
