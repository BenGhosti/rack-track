/** User-facing validation/business error (safe to show in the UI). */
export class UserError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UserError';
	}
}
