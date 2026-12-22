import * as React from "react";
import { createPortal } from "react-dom";

/**
 * Where the page title goes: the top bar of the app shell. null while the bar
 * is mounting, so the title does not flash in the page.
 */
const HeaderSlot = React.createContext<HTMLElement | null>(null);
export const HeaderSlotProvider = HeaderSlot.Provider;

/**
 * The title goes to the top bar. Description and actions stay at the top of the
 * page: description on the left, actions on the right.
 */
export function PageHeader({
	title,
	description,
	actions,
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
	actions?: React.ReactNode;
}) {
	const slot = React.useContext(HeaderSlot);
	return (
		<>
			{slot &&
				createPortal(
					<h1 className="min-w-0 truncate font-semibold text-lg tracking-tight">
						{title}
					</h1>,
					slot,
				)}
			{(description || actions) && (
				<div className="flex flex-wrap items-end justify-between gap-4 pb-6">
					{description && (
						<p className="text-muted-foreground text-sm">{description}</p>
					)}
					{actions && (
						<div className="flex flex-wrap items-center gap-2">{actions}</div>
					)}
				</div>
			)}
		</>
	);
}
