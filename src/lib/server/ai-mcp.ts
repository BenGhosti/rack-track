import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createRackTrackMcpServer } from './mcp';

/** Destructive tools that the in-app assistant may only run after explicit user confirmation. */
export const AI_CONFIRMATION_REQUIRED_TOOLS = new Set(['delete_item']);

export interface AiMcpTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

export interface AiMcpToolResult {
	text: string;
	isError: boolean;
}

export interface AiMcpCallOptions {
	/** Set only by the confirmation endpoint after the user approved a destructive action. */
	confirmed?: boolean;
}

export interface AiMcpSession {
	tools: AiMcpTool[];
	callTool(
		name: string,
		args: Record<string, unknown>,
		options?: AiMcpCallOptions
	): Promise<AiMcpToolResult>;
	close(): Promise<void>;
}

/**
 * Opens an in-process MCP client/server pair backed by the same RackTrack MCP
 * server used at /mcp. No network hop or API key is involved; tool calls are
 * attributed to the synthetic key id "ai-chat" in audit logs.
 */
export async function openAiMcpSession(): Promise<AiMcpSession> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const server = createRackTrackMcpServer('ai-chat');
	const client = new Client(
		{ name: 'racktrack-in-app-ai', version: '1.0.0' },
		{ capabilities: {} }
	);

	const close = async (): Promise<void> => {
		await Promise.allSettled([client.close(), server.close()]);
	};

	try {
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		const listed = await client.listTools();
		const tools: AiMcpTool[] = listed.tools.map((tool) => ({
			name: tool.name,
			description: tool.description ?? tool.title ?? tool.name,
			inputSchema: (tool.inputSchema ?? {
				type: 'object',
				properties: {}
			}) as Record<string, unknown>
		}));
		const allowed = new Set(tools.map((tool) => tool.name));

		return {
			tools,
			async callTool(
				name: string,
				args: Record<string, unknown>,
				options: AiMcpCallOptions = {}
			): Promise<AiMcpToolResult> {
				if (AI_CONFIRMATION_REQUIRED_TOOLS.has(name) && !options.confirmed) {
					return {
						text: 'This tool requires explicit user confirmation in the RackTrack chat and cannot be executed directly.',
						isError: true
					};
				}
				if (!allowed.has(name)) {
					return { text: `Unknown or unavailable tool: ${name}`, isError: true };
				}
				const result = await client.callTool({ name, arguments: args });
				const content = Array.isArray(result.content) ? result.content : [];
				const text = content
					.filter(
						(part): part is { type: 'text'; text: string } =>
							typeof part === 'object' &&
							part !== null &&
							(part as { type?: unknown }).type === 'text' &&
							typeof (part as { text?: unknown }).text === 'string'
					)
					.map((part) => part.text)
					.join('\n');
				return {
					text: text || JSON.stringify(result.structuredContent ?? {}),
					isError: Boolean(result.isError)
				};
			},
			close
		};
	} catch (error) {
		await close();
		throw error;
	}
}
