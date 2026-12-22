import { SearchX } from "lucide-react";
import type * as React from "react";
import { PageHeader } from "../components/page-header";
import { EmptyState } from "../components/ui/empty-state";

export function NotFound({
	title,
	description,
	action,
}: {
	title: string;
	description?: string;
	action?: React.ReactNode;
}) {
	return (
		<>
			<PageHeader title="Not found" />
			<EmptyState
				icon={<SearchX />}
				title={title}
				description={description}
				action={action}
			/>
		</>
	);
}

export function SchemaNotFound({ model }: { model: string }) {
	return (
		<NotFound
			title={`There is no schema named "${model}"`}
			description="Schemas are read when the panel starts. Restart it after changing the config."
		/>
	);
}
