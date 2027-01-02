<script lang="ts">
	import { replaceState as replacePageState } from '$app/navigation';
	import {
		Bot,
		CircleExclamationPoint,
		ImagePlus,
		LoaderCircle,
		Menu,
		Plus,
		RefreshCw,
		Send,
		Trash,
		Wrench,
		X
	} from '@lucide/svelte';
	import { onMount, tick, untrack } from 'svelte';
	import Markdown from '$lib/components/Markdown.svelte';
	import type {
		ChatConfirmation,
		ChatConversation,
		ChatMessage,
		ChatStreamEvent,
		ChatToolActivity,
		ConversationSummary
	} from '$lib/chat-types';
	import {
		CHAT_IMAGE_MAX_DIMENSION,
		MAX_CHAT_IMAGES_PER_MESSAGE,
		MAX_CHAT_IMAGE_BYTES,
		MAX_CHAT_MESSAGE_LENGTH
	} from '$lib/constants';
	import { formatDateTime } from '$lib/format';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	interface AttachmentDraft {
		id: string;
		dataUrl: string;
		name: string;
		width: number;
		height: number;
	}

	const MAX_CLIENT_IMAGE_DIMENSION = CHAT_IMAGE_MAX_DIMENSION;
	const MAX_CLIENT_SOURCE_BYTES = 25 * 1024 * 1024;
	const MAX_CLIENT_DIRECT_BYTES = 5 * 1024 * 1024;
	const MAX_CLIENT_FALLBACK_BYTES = MAX_CLIENT_DIRECT_BYTES;
	const CLIENT_JPEG_QUALITIES = [0.92, 0.86, 0.8, 0.72, 0.62];

	const examplePrompts = [
		'Show me an overview of my inventory.',
		'Which items are marked defective?',
		'Where are my storage drives stored?',
		'Add a new item from a photo.'
	];

	let conversations = $state<ConversationSummary[]>(untrack(() => data.conversations));
	let activeId = $state<string | null>(untrack(() => data.activeConversation?.id ?? null));
	let conversationTitle = $state(untrack(() => data.activeConversation?.title ?? 'New chat'));
	let messages = $state<ChatMessage[]>(untrack(() => data.activeConversation?.messages ?? []));

	let historyOpen = $state(false);
	let loadingConversation = $state(false);
	let deletingId = $state<string | null>(null);
	let confirmingId = $state<string | null>(null);

	let streaming = $state(false);
	let streamStatus = $state('');
	let toolActivity = $state<ChatToolActivity[]>([]);
	let pendingUser = $state<{
		content: string;
		images: Array<{ url: string; width: number; height: number }>;
	} | null>(null);

	let input = $state('');
	let attachments = $state<AttachmentDraft[]>([]);
	let processingImages = $state(false);
	let errorMessage = $state('');
	let retryTarget = $state<{ conversationId: string } | null>(null);
	let attachmentError = $state('');
	let pageError = $state('');

	let fileInput = $state<HTMLInputElement | null>(null);
	let messagesEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLTextAreaElement | null>(null);

	onMount(() => {
		if (messages.length > 0) void scrollToBottom('auto');
	});

	function upsertConversation(summary: ConversationSummary): void {
		conversations = [summary, ...conversations.filter((item) => item.id !== summary.id)];
	}

	function syncUrl(id: string | null): void {
		const path = id ? `/chat?c=${encodeURIComponent(id)}` : '/chat';
		try {
			replacePageState(path, {});
		} catch {
			if (typeof window !== 'undefined') {
				window.history.replaceState(window.history.state, '', path);
			}
		}
	}

	async function scrollToBottom(behavior: ScrollBehavior = 'smooth'): Promise<void> {
		await tick();
		if (messagesEl) messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior });
	}

	function resizeInput(): void {
		const el = inputEl;
		if (!el) return;
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
	}

	function usePrompt(prompt: string): void {
		input = prompt;
		void tick().then(() => {
			inputEl?.focus();
			resizeInput();
		});
	}

	function startNewChat(): void {
		if (streaming || confirmingId) return;
		activeId = null;
		conversationTitle = 'New chat';
		messages = [];
		toolActivity = [];
		pendingUser = null;
		streamStatus = '';
		errorMessage = '';
		retryTarget = null;
		pageError = '';
		attachmentError = '';
		attachments = [];
		input = '';
		historyOpen = false;
		syncUrl(null);
		void tick().then(() => {
			resizeInput();
			inputEl?.focus();
		});
	}

	async function openConversation(id: string): Promise<void> {
		if (streaming || loadingConversation || confirmingId) return;
		historyOpen = false;
		if (id === activeId) {
			scrollToBottom('auto');
			return;
		}
		loadingConversation = true;
		pageError = '';
		errorMessage = '';
		retryTarget = null;
		try {
			const response = await fetch(`/api/chat/conversations/${encodeURIComponent(id)}`);
			let body: unknown = null;
			try {
				body = await response.json();
			} catch {
				body = null;
			}
			if (!response.ok) {
				const message =
					body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
						? (body as { error: string }).error
						: 'Could not load the conversation.';
				throw new Error(message);
			}
			const conversation = body as ChatConversation;
			activeId = conversation.id;
			conversationTitle = conversation.title;
			messages = conversation.messages;
			toolActivity = [];
			pendingUser = null;
			streamStatus = '';
			attachments = [];
			input = '';
			attachmentError = '';
			upsertConversation({
				id: conversation.id,
				title: conversation.title,
				createdAt: conversation.createdAt,
				updatedAt: conversation.updatedAt
			});
			syncUrl(conversation.id);
			await scrollToBottom('auto');
		} catch (error) {
			pageError = error instanceof Error ? error.message : 'Could not load the conversation.';
		} finally {
			loadingConversation = false;
		}
	}

	async function removeConversation(id: string, title: string): Promise<void> {
		if (streaming || deletingId || confirmingId) return;
		if (!window.confirm(`Delete conversation "${title}"? This cannot be undone.`)) return;
		deletingId = id;
		pageError = '';
		try {
			const response = await fetch(`/api/chat/conversations/${encodeURIComponent(id)}`, {
				method: 'DELETE'
			});
			if (!response.ok) {
				let message = 'Could not delete the conversation.';
				try {
					const body = (await response.json()) as { error?: unknown };
					if (typeof body.error === 'string') message = body.error;
				} catch {
					// Keep the fallback message.
				}
				throw new Error(message);
			}
			conversations = conversations.filter((item) => item.id !== id);
			if (activeId === id) {
				activeId = null;
				conversationTitle = 'New chat';
				messages = [];
				toolActivity = [];
				pendingUser = null;
				errorMessage = '';
				retryTarget = null;
				attachmentError = '';
				attachments = [];
				input = '';
				syncUrl(null);
				void tick().then(resizeInput);
			}
		} catch (error) {
			pageError = error instanceof Error ? error.message : 'Could not delete the conversation.';
		} finally {
			deletingId = null;
		}
	}

	async function reloadActiveConversation(): Promise<void> {
		if (!activeId) return;
		try {
			const response = await fetch(`/api/chat/conversations/${encodeURIComponent(activeId)}`);
			if (!response.ok) return;
			const conversation = (await response.json()) as ChatConversation;
			messages = conversation.messages;
			conversationTitle = conversation.title;
		} catch {
			// Keep the state we already have.
		}
	}

	async function resolveConfirmation(
		confirmation: ChatConfirmation,
		decision: 'confirm' | 'cancel'
	): Promise<void> {
		if (streaming || confirmingId) return;
		errorMessage = '';
		pageError = '';
		confirmingId = confirmation.id;
		try {
			const response = await fetch('/api/chat/confirm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ confirmationId: confirmation.id, decision })
			});
			let body: unknown = null;
			try {
				body = await response.json();
			} catch {
				body = null;
			}
			if (!response.ok) {
				const message =
					body &&
					typeof body === 'object' &&
					typeof (body as { error?: unknown }).error === 'string'
						? (body as { error: string }).error
						: 'Could not process the confirmation.';
				throw new Error(message);
			}
			const payload = body as {
				assistantMessage: ChatMessage;
				conversation?: ConversationSummary;
			};
			messages = [
				...messages.map((message) => ({
					...message,
					pendingConfirmations: message.pendingConfirmations.filter(
						(entry) => entry.id !== confirmation.id
					)
				})),
				payload.assistantMessage
			];
			if (payload.conversation) upsertConversation(payload.conversation);
			await scrollToBottom('smooth');
		} catch (error) {
			errorMessage =
				error instanceof Error ? error.message : 'Could not process the confirmation.';
			await reloadActiveConversation();
			await scrollToBottom('smooth');
		} finally {
			confirmingId = null;
		}
	}

	function loadImageElement(url: string): Promise<HTMLImageElement> {
		return new Promise((resolve, reject) => {
			const image = new Image();
			image.onload = () => resolve(image);
			image.onerror = () => reject(new Error('Could not decode image.'));
			image.src = url;
		});
	}

	function fileToDataUrl(file: File): Promise<string> {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result ?? ''));
			reader.onerror = () => reject(new Error('Could not read image file.'));
			reader.readAsDataURL(file);
		});
	}

	async function prepareImage(
		file: File
	): Promise<{ dataUrl: string; width: number; height: number }> {
		const looksLikeHeic =
			/^image\/(heic|heif|avif)$/i.test(file.type) || /\.(heic|heif|avif)$/i.test(file.name);
		const objectUrl = URL.createObjectURL(file);
		try {
			const image = await loadImageElement(objectUrl);
			const sourceWidth = image.naturalWidth;
			const sourceHeight = image.naturalHeight;
			if (!sourceWidth || !sourceHeight) throw new Error('Image has no dimensions.');
			const maxSide = Math.max(sourceWidth, sourceHeight);

			// Preserve already-compressed photos that need no resizing so the server
			// performs the single lossy encode (WebP) instead of adding a JPEG generation.
			const isDirectFormat = /^image\/(jpeg|png|webp)$/i.test(file.type);
			if (isDirectFormat && maxSide <= MAX_CLIENT_IMAGE_DIMENSION && file.size <= MAX_CLIENT_DIRECT_BYTES) {
				const dataUrl = await fileToDataUrl(file);
				if (dataUrl.startsWith('data:image/')) {
					return { dataUrl, width: sourceWidth, height: sourceHeight };
				}
			}

			const scale = Math.min(1, MAX_CLIENT_IMAGE_DIMENSION / maxSide);
			const width = Math.max(1, Math.round(sourceWidth * scale));
			const height = Math.max(1, Math.round(sourceHeight * scale));
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext('2d');
			if (!context) throw new Error('Canvas is unavailable.');
			context.fillStyle = '#ffffff';
			context.fillRect(0, 0, width, height);
			context.drawImage(image, 0, 0, width, height);
			let dataUrl = '';
			for (const quality of CLIENT_JPEG_QUALITIES) {
				dataUrl = canvas.toDataURL('image/jpeg', quality);
				const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
				if (Math.floor((base64.length * 3) / 4) <= MAX_CHAT_IMAGE_BYTES) break;
			}
			if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
				throw new Error('Could not encode image.');
			}
			return { dataUrl, width, height };
		} catch (error) {
			// Browsers that cannot decode HEIC/HEIF/AVIF can still pass the original
			// through to the server (sharp validates and converts it).
			if (looksLikeHeic && file.size <= MAX_CLIENT_FALLBACK_BYTES) {
				const dataUrl = await fileToDataUrl(file);
				if (dataUrl.startsWith('data:image/')) {
					return { dataUrl, width: 0, height: 0 };
				}
			}
			throw error;
		} finally {
			URL.revokeObjectURL(objectUrl);
		}
	}

	async function handleFileSelect(event: Event): Promise<void> {
		const target = event.currentTarget as HTMLInputElement;
		const files = Array.from(target.files ?? []);
		target.value = '';
		if (files.length === 0) return;
		attachmentError = '';

		const remaining = MAX_CHAT_IMAGES_PER_MESSAGE - attachments.length;
		if (remaining <= 0) {
			attachmentError = `At most ${MAX_CHAT_IMAGES_PER_MESSAGE} photos can be attached per message.`;
			return;
		}
		if (files.length > remaining) {
			attachmentError = `Only ${remaining} more photo${remaining === 1 ? '' : 's'} can be attached to this message.`;
		}

		processingImages = true;
		const next = [...attachments];
		for (const file of files.slice(0, remaining)) {
			const isImage =
				file.type.startsWith('image/') || /\.(heic|heif|avif)$/i.test(file.name);
			if (!isImage) {
				attachmentError = `"${file.name}" is not an image file.`;
				continue;
			}
			if (file.size > MAX_CLIENT_SOURCE_BYTES) {
				attachmentError = `"${file.name}" is too large (maximum 25 MB).`;
				continue;
			}
			try {
				const prepared = await prepareImage(file);
				next.push({
					id:
						typeof crypto !== 'undefined' && 'randomUUID' in crypto
							? crypto.randomUUID()
							: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
					...prepared,
					name: file.name
				});
			} catch {
				attachmentError = `Could not process "${file.name}". Try a JPEG, PNG or WebP photo.`;
			}
		}
		attachments = next.slice(0, MAX_CHAT_IMAGES_PER_MESSAGE);
		processingImages = false;
	}

	function removeAttachment(id: string): void {
		if (streaming) return;
		attachments = attachments.filter((attachment) => attachment.id !== id);
		attachmentError = '';
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			void sendMessage();
		}
	}

	type ChatRequestPayload = {
		conversationId: string | null;
		message?: string;
		images?: string[];
		retry?: boolean;
	};

	async function runChatRequest(payload: ChatRequestPayload): Promise<void> {
		const wasRetry = payload.retry === true;
		streaming = true;
		streamStatus = 'Thinking…';
		toolActivity = [];
		let userMessageSaved = false;
		let completed = false;

		try {
			const response = await fetch('/api/chat', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});

			if (!response.ok) {
				let message = `Request failed (HTTP ${response.status}).`;
				try {
					const body = (await response.json()) as { error?: unknown };
					if (typeof body.error === 'string') message = body.error;
				} catch {
					// Keep the fallback message.
				}
				throw new Error(message);
			}
			if (!response.body) throw new Error('The server returned an empty response.');

			const handleEvent = (event: ChatStreamEvent): void => {
				if (event.type === 'conversation') {
					userMessageSaved = true;
					activeId = event.conversation.id;
					conversationTitle = event.conversation.title;
					upsertConversation(event.conversation);
					syncUrl(event.conversation.id);
					return;
				}
				if (event.type === 'tool') {
					toolActivity = [
						...toolActivity,
						{ name: event.name, ok: event.ok, summary: event.summary }
					];
					streamStatus = 'Using inventory tools…';
					void scrollToBottom('auto');
					return;
				}
				if (event.type === 'done') {
					completed = true;
					userMessageSaved = true;
					activeId = event.conversation.id;
					conversationTitle = event.conversation.title;
					const withUser = messages.some((message) => message.id === event.userMessage.id)
						? messages
						: [...messages, event.userMessage];
					messages = [...withUser, event.assistantMessage];
					upsertConversation(event.conversation);
					syncUrl(event.conversation.id);
					pendingUser = null;
					toolActivity = [];
					streamStatus = '';
					input = '';
					attachments = [];
					attachmentError = '';
					errorMessage = '';
					retryTarget = null;
					void tick().then(() => {
						resizeInput();
						void scrollToBottom('smooth');
					});
					return;
				}
				if (event.type === 'error') {
					userMessageSaved = true;
					if (!messages.some((message) => message.id === event.userMessage.id)) {
						messages = [...messages, event.userMessage];
					}
					pendingUser = null;
					toolActivity = [];
					streamStatus = '';
					input = '';
					attachments = [];
					attachmentError = '';
					errorMessage = event.error;
					retryTarget = { conversationId: event.userMessage.conversationId };
					void tick().then(() => {
						resizeInput();
						void scrollToBottom('smooth');
					});
				}
			};

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			const processLine = (line: string): void => {
				if (!line.trim()) return;
				let event: ChatStreamEvent;
				try {
					event = JSON.parse(line) as ChatStreamEvent;
				} catch {
					return;
				}
				handleEvent(event);
			};

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let newlineIndex = buffer.indexOf('\n');
				while (newlineIndex >= 0) {
					processLine(buffer.slice(0, newlineIndex));
					buffer = buffer.slice(newlineIndex + 1);
					newlineIndex = buffer.indexOf('\n');
				}
			}
			buffer += decoder.decode();
			if (buffer.trim()) processLine(buffer);
		} catch (error) {
			if (!completed) {
				errorMessage =
					error instanceof Error ? error.message : 'The AI request failed. Please try again.';
			}
			if (userMessageSaved || wasRetry) {
				pendingUser = null;
				input = '';
				attachments = [];
				attachmentError = '';
				if (activeId) {
					retryTarget = { conversationId: activeId };
					try {
						const response = await fetch(
							`/api/chat/conversations/${encodeURIComponent(activeId)}`
						);
						if (response.ok) {
							const conversation = (await response.json()) as ChatConversation;
							messages = conversation.messages;
							conversationTitle = conversation.title;
						}
					} catch {
						// Keep the state we already have.
					}
				}
				void tick().then(() => {
					resizeInput();
					void scrollToBottom('smooth');
				});
			} else {
				pendingUser = null;
			}
		} finally {
			streaming = false;
			streamStatus = '';
			toolActivity = [];
		}
	}

	async function sendMessage(): Promise<void> {
		if (streaming || loadingConversation || processingImages || confirmingId) return;
		errorMessage = '';
		pageError = '';
		retryTarget = null;
		const content = input.trim();
		if (!content && attachments.length === 0) {
			errorMessage = 'Write a message or attach a photo.';
			return;
		}
		if (content.length > MAX_CHAT_MESSAGE_LENGTH) {
			errorMessage = `Message is too long (maximum ${MAX_CHAT_MESSAGE_LENGTH} characters).`;
			return;
		}

		const imagesPayload = attachments.map((attachment) => attachment.dataUrl);
		const localImages = attachments.map((attachment) => ({
			url: attachment.dataUrl,
			width: attachment.width,
			height: attachment.height
		}));
		pendingUser = { content, images: localImages };
		await runChatRequest({
			conversationId: activeId,
			message: content,
			images: imagesPayload
		});
	}

	async function retryLastResponse(): Promise<void> {
		if (streaming || loadingConversation || processingImages || confirmingId) return;
		if (!retryTarget) return;
		errorMessage = '';
		pageError = '';
		pendingUser = null;
		await runChatRequest({ conversationId: retryTarget.conversationId, retry: true });
	}
</script>

<svelte:head>
	<title>AI Chat · RackTrack</title>
</svelte:head>

{#if !data.aiEnabled}
	<div class="mx-auto max-w-2xl space-y-4">
		<div>
			<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Assistant</p>
			<h1 class="page-title mt-1">AI Chat</h1>
		</div>
		<section class="card p-6 text-center sm:p-10">
			<div class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent">
				<Bot size={28} aria-hidden="true" />
			</div>
			<h2 class="mt-4 text-xl font-bold">
				{data.aiConfigured ? 'AI assistant is disabled' : 'AI provider is not configured'}
			</h2>
			<p class="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
				{#if data.aiConfigured}
					The in-app AI assistant is turned off. Enable it in Settings to chat with your inventory
					and create items from photos.
				{:else}
					Set <code class="mono text-xs text-fg">AI_API_URL</code> (and optionally
					<code class="mono text-xs text-fg">AI_MODEL</code> and
					<code class="mono text-xs text-fg">AI_API_KEY</code>) in the server environment, restart
					RackTrack, then enable the assistant in Settings. See
					<code class="mono text-xs text-fg">.env.example</code> and
					<code class="mono text-xs text-fg">docs/MCP.md</code>.
				{/if}
			</p>
			<a href="/settings" class="btn btn-primary mt-5">Open Settings</a>
		</section>
	</div>
{:else}
	<div class="chat-page space-y-3 sm:space-y-4">
		<div class="flex items-center justify-between gap-2 sm:items-end">
			<div class="hidden sm:block">
				<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">
					Inventory assistant
				</p>
				<h1 class="page-title mt-1">AI Chat</h1>
				<p class="page-subtitle mt-1">
					Ask about your inventory, update items, or attach a photo to create a new item.
				</p>
			</div>
			<h1 class="page-title text-lg sm:hidden">AI Chat</h1>
			<div class="flex items-center gap-1.5 sm:gap-2">
				<button
					class="btn btn-secondary btn-sm lg:hidden"
					type="button"
					onclick={() => (historyOpen = !historyOpen)}
					aria-expanded={historyOpen}
				>
					<Menu size={15} aria-hidden="true" /> History
				</button>
				<button
					class="btn btn-primary btn-sm"
					type="button"
					onclick={startNewChat}
					disabled={streaming || confirmingId !== null}
				>
					<Plus size={15} aria-hidden="true" /> New chat
				</button>
			</div>
		</div>

		{#if pageError}
			<div class="alert alert-error" role="alert">
				<CircleExclamationPoint size={16} aria-hidden="true" />
				<span class="min-w-0 flex-1">{pageError}</span>
				<button
					type="button"
					class="shrink-0 rounded p-0.5 hover:bg-surface-2"
					onclick={() => (pageError = '')}
					aria-label="Dismiss error"
				>
					<X size={15} aria-hidden="true" />
				</button>
			</div>
		{/if}

		<div class="grid gap-3 sm:gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
			<aside
				class="card chat-history min-w-0 p-3 {historyOpen ? 'flex flex-col' : 'hidden'} lg:flex lg:flex-col"
				aria-label="Conversation history"
			>
				<div class="flex items-center justify-between gap-2 px-1 pb-2">
					<h2 class="section-title text-sm">History</h2>
					<span class="text-xs text-faint">{conversations.length}</span>
				</div>
				{#if conversations.length === 0}
					<p class="rounded-xl border border-dashed border-line-strong px-3 py-4 text-center text-xs text-faint">
						No conversations yet.
					</p>
				{:else}
					<ul class="max-h-[42dvh] space-y-1 overflow-y-auto lg:max-h-none lg:min-h-0 lg:flex-1">
						{#each conversations as conversation (conversation.id)}
							{@const isActive = conversation.id === activeId}
							<li
								class="flex items-center gap-1 rounded-xl border transition-colors {isActive
									? 'border-accent/40 bg-accent/10'
									: 'border-transparent hover:bg-surface-2/70'}"
							>
								<button
									type="button"
									class="min-w-0 flex-1 px-3 py-2 text-left"
									onclick={() => openConversation(conversation.id)}
									disabled={streaming || loadingConversation}
								>
									<span
										class="block truncate text-sm font-medium {isActive ? 'text-accent' : ''}"
									>
										{conversation.title}
									</span>
									<span class="mt-0.5 block truncate text-[11px] text-faint">
										{formatDateTime(conversation.updatedAt)}
									</span>
								</button>
								<button
									type="button"
									class="btn btn-ghost btn-icon mr-1 shrink-0"
									onclick={() => removeConversation(conversation.id, conversation.title)}
									disabled={streaming || deletingId !== null}
									aria-label={`Delete conversation ${conversation.title}`}
									title="Delete conversation"
								>
									{#if deletingId === conversation.id}
										<LoaderCircle size={14} class="animate-spin" aria-hidden="true" />
									{:else}
										<Trash size={14} aria-hidden="true" />
									{/if}
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</aside>

			<section class="card chat-panel flex min-w-0 flex-col overflow-hidden" aria-label="Chat">
				<header class="flex items-center gap-2.5 border-b border-line px-3 py-2 sm:gap-3 sm:px-4 sm:py-3">
					<span
						class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent sm:h-9 sm:w-9"
					>
						<Bot size={17} aria-hidden="true" />
					</span>
					<div class="min-w-0 flex-1">
						<h2 class="truncate text-sm font-semibold">{conversationTitle}</h2>
						<p class="hidden truncate text-[11px] text-faint sm:block">
							{#if data.aiModel}
								<span class="mono">{data.aiModel}</span> ·
							{:else}
								Provider default model ·
							{/if}
							can read &amp; edit inventory
						</p>
					</div>
					{#if loadingConversation}
						<LoaderCircle size={16} class="animate-spin text-faint" aria-hidden="true" />
					{/if}
				</header>

				<div
					class="chat-messages flex-1 overflow-y-auto px-2.5 py-3 sm:px-5 sm:py-4"
					bind:this={messagesEl}
				>
					{#if messages.length === 0 && !pendingUser}
						<div class="flex min-h-full flex-col items-center justify-center px-1 py-4 text-center sm:px-2 sm:py-6">
							<div
								class="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/10 text-accent sm:h-14 sm:w-14"
							>
								<Bot size={24} aria-hidden="true" />
							</div>
							<h2 class="mt-3 text-base font-bold sm:mt-4 sm:text-xl">How can I help with your inventory?</h2>
							<p class="mt-1.5 max-w-md text-xs leading-relaxed text-muted sm:mt-2 sm:text-sm">
								Ask about items, locations or categories — or attach a photo and ask me to add the
								item. I can read and update inventory through RackTrack's tools.
							</p>
							<div class="mt-4 grid w-full max-w-lg gap-1.5 sm:mt-5 sm:grid-cols-2 sm:gap-2">
								{#each examplePrompts as prompt}
									<button
										type="button"
										class="example-prompt"
										onclick={() => usePrompt(prompt)}
									>
										{prompt}
									</button>
								{/each}
							</div>
						</div>
					{:else}
						<div class="space-y-3 sm:space-y-4">
							{#each messages as message (message.id)}
								{#if message.role === 'user'}
									<div class="flex flex-col items-end gap-1.5">
										<div class="message-user max-w-[92%] sm:max-w-[78%]">
											{#if message.content}
												<p class="whitespace-pre-wrap break-words">{message.content}</p>
											{/if}
											{#if message.images.length > 0}
												<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
													{#each message.images as image (image.id)}
														<a
															href={`/api/chat/images/${image.id}`}
															target="_blank"
															rel="noopener noreferrer"
															class="block overflow-hidden rounded-lg border border-line bg-surface-2"
														>
															<img
																src={`/api/chat/images/${image.id}`}
																width={image.width || undefined}
																height={image.height || undefined}
																alt="Uploaded attachment"
																class="h-28 w-full object-cover"
																loading="lazy"
															/>
														</a>
													{/each}
												</div>
											{/if}
										</div>
										<span class="text-[10px] text-faint">{formatDateTime(message.createdAt)}</span>
									</div>
								{:else}
									<div class="flex items-start gap-2.5">
										<span
											class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"
										>
											<Bot size={15} aria-hidden="true" />
										</span>
										<div class="min-w-0 max-w-[92%] sm:max-w-[82%]">
											<div class="message-assistant">
												<Markdown content={message.content} />
											</div>
											{#if message.toolActivity.length > 0}
												<div class="mt-2 flex flex-wrap gap-1.5">
													{#each message.toolActivity as activity}
														<span
															class="tool-chip"
															class:tool-chip-error={!activity.ok}
															title={activity.name}
														>
															<Wrench size={12} class="mt-0.5 shrink-0" aria-hidden="true" />
															<span class="mono shrink-0 text-[10px] uppercase tracking-wide text-faint">
																{activity.name.replaceAll('_', ' ')}
															</span>
															{#if activity.summary}
																<span class="min-w-0 break-words">· {activity.summary}</span>
															{/if}
														</span>
													{/each}
												</div>
											{/if}
											{#if message.pendingConfirmations.length > 0}
												<div class="mt-2 space-y-2">
													{#each message.pendingConfirmations as confirmation (confirmation.id)}
														<div class="confirmation-card" role="group" aria-label="Delete confirmation">
															<div class="min-w-0 flex-1">
																<p class="text-xs font-semibold">{confirmation.summary}</p>
																<p class="mt-0.5 text-[11px] text-faint">
																	This permanently removes the item and its photos. This cannot be
																	undone.
																</p>
															</div>
															<div class="flex shrink-0 items-center gap-1.5">
																<button
																	type="button"
																	class="btn btn-danger btn-sm"
																	onclick={() => resolveConfirmation(confirmation, 'confirm')}
																	disabled={streaming || confirmingId !== null}
																>
																	{#if confirmingId === confirmation.id}
																		<LoaderCircle size={13} class="animate-spin" aria-hidden="true" />
																	{/if}
																	Confirm delete
																</button>
																<button
																	type="button"
																	class="btn btn-secondary btn-sm"
																	onclick={() => resolveConfirmation(confirmation, 'cancel')}
																	disabled={streaming || confirmingId !== null}
																>
																	Cancel
																</button>
															</div>
														</div>
													{/each}
												</div>
											{/if}
											<span class="mt-1 block text-[10px] text-faint">
												{formatDateTime(message.createdAt)}
											</span>
										</div>
									</div>
								{/if}
							{/each}

							{#if pendingUser}
								<div class="flex flex-col items-end gap-1.5">
									<div class="message-user max-w-[92%] sm:max-w-[78%]">
										{#if pendingUser.content}
											<p class="whitespace-pre-wrap break-words">{pendingUser.content}</p>
										{/if}
										{#if pendingUser.images.length > 0}
											<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
												{#each pendingUser.images as image, index (index)}
													<div
														class="overflow-hidden rounded-lg border border-line bg-surface-2"
													>
														<img
															src={image.url}
															alt="Pending attachment"
															class="h-28 w-full object-cover"
														/>
													</div>
												{/each}
											</div>
										{/if}
									</div>
									<span class="text-[10px] text-faint">Sending…</span>
								</div>

								<div class="flex items-start gap-2.5">
									<span
										class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"
									>
										<Bot size={15} aria-hidden="true" />
									</span>
									<div class="min-w-0 max-w-[92%] sm:max-w-[82%]">
										<div class="message-assistant inline-flex items-center gap-2 text-muted">
											<LoaderCircle size={14} class="animate-spin" aria-hidden="true" />
											<span class="text-xs">{streamStatus || 'Thinking…'}</span>
										</div>
										{#if toolActivity.length > 0}
											<div class="mt-2 flex flex-wrap gap-1.5">
												{#each toolActivity as activity}
													<span
														class="tool-chip"
														class:tool-chip-error={!activity.ok}
														title={activity.name}
													>
														<Wrench size={12} class="mt-0.5 shrink-0" aria-hidden="true" />
														<span class="mono shrink-0 text-[10px] uppercase tracking-wide text-faint">
															{activity.name.replaceAll('_', ' ')}
														</span>
														{#if activity.summary}
															<span class="min-w-0 break-words">· {activity.summary}</span>
														{/if}
													</span>
												{/each}
											</div>
										{/if}
									</div>
								</div>
							{/if}

							{#if streaming && !pendingUser}
								<div class="flex items-start gap-2.5">
									<span
										class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"
									>
										<Bot size={15} aria-hidden="true" />
									</span>
									<div class="min-w-0 max-w-[92%] sm:max-w-[82%]">
										<div class="message-assistant inline-flex items-center gap-2 text-muted">
											<LoaderCircle size={14} class="animate-spin" aria-hidden="true" />
											<span class="text-xs">{streamStatus || 'Thinking…'}</span>
										</div>
										{#if toolActivity.length > 0}
											<div class="mt-2 flex flex-wrap gap-1.5">
												{#each toolActivity as activity}
													<span
														class="tool-chip"
														class:tool-chip-error={!activity.ok}
														title={activity.name}
													>
														<Wrench size={12} class="mt-0.5 shrink-0" aria-hidden="true" />
														<span class="mono shrink-0 text-[10px] uppercase tracking-wide text-faint">
															{activity.name.replaceAll('_', ' ')}
														</span>
														{#if activity.summary}
															<span class="min-w-0 break-words">· {activity.summary}</span>
														{/if}
													</span>
												{/each}
											</div>
										{/if}
									</div>
								</div>
							{/if}
						</div>
					{/if}
				</div>

				<div class="border-t border-line bg-bg-elevated/50 p-2.5 sm:p-4">
					{#if errorMessage}
						<div class="alert alert-error mb-2 sm:mb-3" role="alert">
							<CircleExclamationPoint size={16} aria-hidden="true" />
							<div class="min-w-0 flex-1 space-y-2">
								<p class="break-words">{errorMessage}</p>
								{#if retryTarget}
									<button
										type="button"
										class="btn btn-secondary btn-sm"
										onclick={() => void retryLastResponse()}
										disabled={streaming || loadingConversation || processingImages}
									>
										<RefreshCw size={13} aria-hidden="true" />
										Retry
									</button>
								{/if}
							</div>
							<button
								type="button"
								class="shrink-0 rounded p-0.5 hover:bg-surface-2"
								onclick={() => {
									errorMessage = '';
									retryTarget = null;
								}}
								aria-label="Dismiss error"
							>
								<X size={15} aria-hidden="true" />
							</button>
						</div>
					{/if}
					{#if attachmentError}
						<div class="alert alert-warn mb-3" role="alert">
							<CircleExclamationPoint size={16} aria-hidden="true" />
							<span class="min-w-0 flex-1">{attachmentError}</span>
							<button
								type="button"
								class="shrink-0 rounded p-0.5 hover:bg-surface-2"
								onclick={() => (attachmentError = '')}
								aria-label="Dismiss photo warning"
							>
								<X size={15} aria-hidden="true" />
							</button>
						</div>
					{/if}

					{#if attachments.length > 0 || processingImages}
						<div class="mb-3 flex flex-wrap gap-2">
							{#each attachments as attachment (attachment.id)}
								<div
									class="relative h-16 w-16 overflow-hidden rounded-lg border border-line bg-surface-2"
								>
									<img
										src={attachment.dataUrl}
										alt={attachment.name || 'Photo preview'}
										class="h-full w-full object-cover"
									/>
									<button
										type="button"
										class="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-bg/85 text-fg shadow"
										onclick={() => removeAttachment(attachment.id)}
										disabled={streaming}
										aria-label={`Remove ${attachment.name || 'photo'}`}
									>
										<X size={12} aria-hidden="true" />
									</button>
								</div>
							{/each}
							{#if processingImages}
								<div
									class="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-line-strong text-faint"
								>
									<LoaderCircle size={18} class="animate-spin" aria-hidden="true" />
								</div>
							{/if}
							<span class="self-end text-[11px] text-faint">
								{attachments.length}/{MAX_CHAT_IMAGES_PER_MESSAGE} photos
							</span>
						</div>
					{/if}

					<form
						class="flex items-end gap-2"
						onsubmit={(event) => {
							event.preventDefault();
							void sendMessage();
						}}
					>
						<input
							bind:this={fileInput}
							type="file"
							accept="image/*"
							multiple
							class="sr-only"
							tabindex="-1"
							aria-hidden="true"
							onchange={handleFileSelect}
						/>
						<button
							type="button"
							class="btn btn-ghost btn-icon shrink-0"
							onclick={() => fileInput?.click()}
							disabled={
								streaming ||
								processingImages ||
								attachments.length >= MAX_CHAT_IMAGES_PER_MESSAGE
							}
							aria-label="Attach photos"
							title="Attach photos"
						>
							<ImagePlus size={19} aria-hidden="true" />
						</button>
						<label class="sr-only" for="chat-message-input">Message</label>
						<textarea
							id="chat-message-input"
							bind:this={inputEl}
							bind:value={input}
							class="textarea chat-input min-w-0 flex-1"
							rows="1"
							placeholder="Message…"
							maxlength={MAX_CHAT_MESSAGE_LENGTH}
							onkeydown={handleKeydown}
							oninput={resizeInput}
							disabled={streaming}
						></textarea>
						<button
							type="submit"
							class="btn btn-primary btn-icon shrink-0"
							disabled={
								streaming ||
								loadingConversation ||
								processingImages ||
								(!input.trim() && attachments.length === 0)
							}
							aria-label="Send message"
							title="Send message"
						>
							{#if streaming}
								<LoaderCircle size={18} class="animate-spin" aria-hidden="true" />
							{:else}
								<Send size={18} aria-hidden="true" />
							{/if}
						</button>
					</form>
					<p class="mt-1.5 text-[10px] leading-snug text-faint sm:mt-2 sm:text-[11px] sm:leading-relaxed">
						<span class="hidden sm:inline">
							The assistant can read and change inventory through RackTrack tools. Verify
							important changes before relying on them.
						</span>
						<span class="sm:hidden">Verify important changes before relying on them.</span>
					</p>
				</div>
			</section>
		</div>
	</div>
{/if}

<style>
	.chat-panel {
		height: calc(100dvh - 16.5rem - env(safe-area-inset-bottom));
		min-height: 26rem;
	}
	.chat-page {
		min-width: 0;
	}
	.message-user {
		border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
		background: color-mix(in srgb, var(--accent) 12%, transparent);
		border-radius: 1rem 1rem 0.4rem 1rem;
		padding: 0.65rem 0.85rem;
		font-size: 0.9rem;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.message-assistant {
		border: 1px solid var(--line);
		background: color-mix(in srgb, var(--surface-2) 70%, transparent);
		border-radius: 1rem 1rem 1rem 0.4rem;
		padding: 0.65rem 0.85rem;
		font-size: 0.9rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.example-prompt {
		border: 1px solid var(--line);
		background: color-mix(in srgb, var(--surface-2) 45%, transparent);
		border-radius: 0.75rem;
		padding: 0.65rem 0.85rem;
		text-align: left;
		font-size: 0.84rem;
		line-height: 1.35;
		color: var(--muted);
		transition:
			border-color 0.15s ease,
			color 0.15s ease,
			background-color 0.15s ease;
	}
	.example-prompt:hover {
		border-color: var(--accent);
		color: var(--fg);
		background: color-mix(in srgb, var(--accent) 7%, transparent);
	}
	.tool-chip {
		display: inline-flex;
		align-items: flex-start;
		gap: 0.35rem;
		max-width: 100%;
		border: 1px solid var(--line);
		border-radius: 0.55rem;
		background: var(--bg-elevated);
		padding: 0.25rem 0.5rem;
		font-size: 0.7rem;
		line-height: 1.4;
		color: var(--muted);
	}
	.tool-chip-error {
		border-color: color-mix(in srgb, var(--danger) 40%, transparent);
		color: var(--danger);
	}
	.confirmation-card {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.65rem;
		border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
		border-radius: 0.75rem;
		background: color-mix(in srgb, var(--danger) 8%, var(--bg-elevated));
		padding: 0.65rem 0.75rem;
	}
	.chat-input {
		min-height: 2.65rem;
		max-height: 9rem;
		resize: none;
		overflow-y: auto;
	}
	@media (max-width: 639px) {
		.chat-page {
			margin-top: -0.375rem;
		}
		.chat-page .chat-panel {
			height: calc(100dvh - 13rem - env(safe-area-inset-bottom));
			min-height: 22rem;
		}
		.chat-page .message-user,
		.chat-page .message-assistant {
			padding: 0.55rem 0.7rem;
			font-size: 0.84rem;
		}
		.chat-page .message-user {
			line-height: 1.45;
		}
		.chat-page .message-assistant {
			line-height: 1.48;
		}
		.chat-page .example-prompt {
			padding: 0.48rem 0.7rem;
			font-size: 0.78rem;
		}
		.chat-page .chat-input {
			min-height: 2.5rem;
			padding: 0.5rem 0.7rem;
			font-size: 0.9rem;
		}
	}
	@media (min-width: 1024px) {
		.chat-panel {
			height: calc(100dvh - 14.5rem);
			min-height: 30rem;
		}
		.chat-history {
			height: calc(100dvh - 14.5rem);
		}
	}
</style>
