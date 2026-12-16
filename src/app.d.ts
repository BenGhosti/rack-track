import type { AuthUser } from '$lib/server/auth';
import type { AppConfig } from '$lib/server/config';

declare global {
	namespace App {
		interface Locals {
			config: AppConfig;
			peerIp: string;
			clientIp: string;
			isHttps: boolean;
			user: AuthUser | null;
			sessionId: string | null;
		}

		interface PageData {
			user?: AuthUser | null;
		}

		interface Error {
			message: string;
		}

		interface Platform {}
	}
}

export {};
