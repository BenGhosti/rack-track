export type ChatRole = 'user' | 'assistant';

export interface ConversationSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
}

export interface ChatImageMeta {
	id: string;
	width: number;
	height: number;
}

export interface ChatToolActivity {
	name: string;
	ok: boolean;
	summary: string;
}

export interface ChatConfirmation {
	id: string;
	summary: string;
	createdAt: string;
}

export interface ChatMessage {
	id: string;
	conversationId: string;
	role: ChatRole;
	content: string;
	toolActivity: ChatToolActivity[];
	images: ChatImageMeta[];
	pendingConfirmations: ChatConfirmation[];
	createdAt: string;
}

export interface ChatConversation extends ConversationSummary {
	messages: ChatMessage[];
}

export type ChatStreamEvent =
	| { type: 'conversation'; conversation: ConversationSummary }
	| { type: 'tool'; name: string; ok: boolean; summary: string }
	| {
			type: 'done';
			conversation: ConversationSummary;
			userMessage: ChatMessage;
			assistantMessage: ChatMessage;
	  }
	| { type: 'error'; error: string; userMessage: ChatMessage };
