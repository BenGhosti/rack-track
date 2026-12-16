/** Structured security/event log to stdout (container log). Never pass secrets here. */
export function logEvent(event: string, fields: Record<string, unknown> = {}): void {
	const line = JSON.stringify({
		ts: new Date().toISOString(),
		component: 'racktrack',
		event,
		...fields
	});
	console.log(line);
}
