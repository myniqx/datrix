/** Errors of a field; without any, the rule its value breaks at the moment */
export function FieldMessages({
	id,
	errors,
	hint,
}: {
	id: string;
	errors: readonly string[] | undefined;
	hint?: string | undefined;
}) {
	return (
		<div id={id} className="grid gap-1 text-xs empty:hidden">
			{errors?.map((message) => (
				<p key={message} data-testid="field-error" className="text-destructive">
					{message}
				</p>
			))}
			{!errors && hint && <p className="text-warning">{hint}</p>}
		</div>
	);
}
