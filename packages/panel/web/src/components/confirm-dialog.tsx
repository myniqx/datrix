import { useSuspenseQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import type * as React from "react";
import { infoQuery } from "../lib/queries";
import { Alert, AlertDescription } from "./ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

/** Asks before the structure of the database is changed, and names it */
export function ConfirmDialog({
	open,
	title,
	note,
	action,
	destructive = false,
	disabled = false,
	running,
	error,
	onConfirm,
	onClose,
	children,
}: {
	open: boolean;
	title: string;
	/** After the name of the database */
	note: string;
	action: string;
	destructive?: boolean;
	disabled?: boolean;
	running: boolean;
	error?: string | undefined;
	onConfirm: () => void;
	onClose: () => void;
	children?: React.ReactNode;
}) {
	const { data: info } = useSuspenseQuery(infoQuery);
	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !running) onClose();
			}}
		>
			<AlertDialogContent>
				<div className="grid grid-cols-[minmax(0,1fr)] gap-3">
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription className="break-words text-sm">
						In{" "}
						<strong className="font-semibold" data-testid="confirm-database">
							{info.database ?? "the connected database"}
						</strong>{" "}
						({[info.adapter, info.host].filter(Boolean).join(", ")}). {note}
					</AlertDialogDescription>
					{children}
				</div>
				{error !== undefined && (
					<Alert variant="destructive">
						<TriangleAlert />
						<AlertDescription className="whitespace-pre-wrap break-words">
							{error}
						</AlertDescription>
					</Alert>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel asChild>
						<Button variant="outline" disabled={running}>
							Cancel
						</Button>
					</AlertDialogCancel>
					<Button
						variant={destructive ? "destructive" : "primary"}
						loading={running}
						disabled={disabled}
						onClick={onConfirm}
					>
						{action}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
