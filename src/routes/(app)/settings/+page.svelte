<script lang="ts">
	import {
		Bot,
		Check,
		CircleCheck,
		CircleExclamationPoint,
		Copy,
		Download,
		Info,
		KeyRound,
		LockKeyhole,
		LogOut,
		Plus,
		RefreshCw,
		ShieldCheck,
		Smartphone,
		Tags,
		Trash
	} from '@lucide/svelte';
	import { formatDateTime, pluralize } from '$lib/format';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const errorMessage = $derived(form && 'error' in form ? form.error : '');
	const successMessage = $derived(form && 'success' in form ? form.success : '');
	const infoMessage = $derived(form && 'info' in form ? form.info : '');
	const newRecoveryCodes = $derived(
		form && form.action === 'regenerateRecovery' && 'recoveryCodes' in form
			? form.recoveryCodes
			: []
	);
	const totpSetup = $derived(
		form && form.action === 'beginTotpReset' && 'totpSetup' in form ? form.totpSetup : null
	);
	const newApiKey = $derived(
		form && form.action === 'createApiKey' && 'newApiKey' in form ? form.newApiKey : null
	);

	let copied = $state(false);
	let copyError = $state('');
	let copiedKey = $state(false);
	let copyKeyError = $state('');

	async function copyNewApiKey() {
		if (!newApiKey) return;
		copyKeyError = '';
		try {
			await navigator.clipboard.writeText(newApiKey.token);
			copiedKey = true;
			setTimeout(() => (copiedKey = false), 2000);
		} catch {
			copyKeyError = 'Could not copy to clipboard. Select and copy the key manually.';
		}
	}

	async function copyNewCodes() {
		copyError = '';
		try {
			await navigator.clipboard.writeText(newRecoveryCodes.join('\n'));
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			copyError = 'Could not copy to clipboard. Select and copy the codes manually.';
		}
	}

	function downloadNewCodes() {
		const blob = new Blob([`RackTrack recovery codes\n\n${newRecoveryCodes.join('\n')}\n`], {
			type: 'text/plain'
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'racktrack-recovery-codes.txt';
		link.click();
		URL.revokeObjectURL(url);
	}
</script>

<svelte:head>
	<title>Settings · RackTrack</title>
</svelte:head>

<div class="mx-auto max-w-6xl space-y-5">
	<div>
		<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Account & data</p>
		<h1 class="page-title mt-1">Settings</h1>
		<p class="page-subtitle mt-1">
			Login, two-factor authentication, sessions, AI assistant, categories and exports.
		</p>
	</div>

	{#if successMessage}
		<div class="alert alert-success" role="status">
			<CircleCheck size={16} aria-hidden="true" /> {successMessage}
		</div>
	{/if}
	{#if infoMessage}
		<div class="alert alert-info" role="status">
			<Info size={16} aria-hidden="true" /> {infoMessage}
		</div>
	{/if}
	{#if errorMessage}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" /> {errorMessage}
		</div>
	{/if}

	{#if newRecoveryCodes.length > 0}
		<section class="card border-accent/40 p-5 sm:p-6">
			<div class="flex items-center gap-2 text-ok">
				<ShieldCheck size={18} aria-hidden="true" />
				<h2 class="section-title text-fg">New recovery codes</h2>
			</div>
			<p class="mt-2 text-sm text-muted">
				These codes are shown only now. Each works once if you lose your authenticator app. Store
				them offline in a safe place.
			</p>
			<ul class="mono mt-4 grid grid-cols-2 gap-2 rounded-xl border border-line bg-bg-elevated p-4 text-sm sm:grid-cols-5">
				{#each newRecoveryCodes as code}
					<li class="rounded-md bg-surface-2 px-2 py-1.5 text-center tracking-wider">{code}</li>
				{/each}
			</ul>
			<div class="mt-3 flex flex-wrap gap-2">
				<button class="btn btn-secondary btn-sm" type="button" onclick={copyNewCodes}>
					{#if copied}<Check size={14} aria-hidden="true" /> Copied{:else}<Copy size={14} aria-hidden="true" /> Copy codes{/if}
				</button>
				<button class="btn btn-secondary btn-sm" type="button" onclick={downloadNewCodes}>
					<Download size={14} aria-hidden="true" /> Download .txt
				</button>
			</div>
			{#if copyError}<p class="mt-2 text-xs text-danger">{copyError}</p>{/if}
		</section>
	{/if}

	{#if newApiKey}
		<section class="card border-accent/40 p-5 sm:p-6">
			<div class="flex items-center gap-2 text-accent">
				<KeyRound size={18} aria-hidden="true" />
				<h2 class="section-title text-fg">New API key: {newApiKey.name}</h2>
			</div>
			<p class="mt-2 text-sm text-muted">
				Copy this key now. For security it is stored hashed and <strong class="text-fg">will not be shown again</strong>.
				Use it as <code class="mono text-xs text-fg">Authorization: Bearer &lt;key&gt;</code> against the MCP endpoint.
			</p>
			<div class="mt-3 flex flex-col gap-2 sm:flex-row">
				<code class="mono min-w-0 flex-1 break-all rounded-xl border border-line bg-bg-elevated px-3.5 py-2.5 text-xs">{newApiKey.token}</code>
				<button class="btn btn-secondary shrink-0" type="button" onclick={copyNewApiKey}>
					{#if copiedKey}<Check size={15} aria-hidden="true" /> Copied{:else}<Copy size={15} aria-hidden="true" /> Copy key{/if}
				</button>
			</div>
			{#if copyKeyError}<p class="mt-2 text-xs text-danger">{copyKeyError}</p>{/if}
			<p class="mt-2 text-xs text-faint">
				Endpoint: <code class="mono text-muted">{data.mcpUrl}</code> · Setup and tool reference:
				<code class="mono text-muted">docs/MCP.md</code>
			</p>
		</section>
	{/if}

	<div class="grid items-start gap-5 lg:grid-cols-2">
		<div class="min-w-0 space-y-5">
			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<LockKeyhole size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">Account</h2>
				</div>
				<p class="mt-2 text-sm text-muted">
					Signed in as <span class="font-semibold text-fg">{data.username}</span>. This is the only
					account on this instance.
				</p>
				<form method="POST" action="?/changeUsername" class="mt-4 space-y-3">
					<div>
						<label class="label" for="account-username">Username</label>
						<input
							id="account-username"
							name="username"
							class="input"
							value={data.username}
							minlength="3"
							maxlength="32"
							autocomplete="username"
							required
						/>
					</div>
					<div>
						<label class="label" for="account-username-password">Current password</label>
						<input
							id="account-username-password"
							name="currentPassword"
							type="password"
							class="input"
							autocomplete="current-password"
							required
						/>
					</div>
					<button class="btn btn-secondary" type="submit">Update username</button>
				</form>
				<form method="POST" action="/logout" class="mt-4 border-t border-line pt-4">
					<button class="btn btn-ghost btn-sm" type="submit">
						<LogOut size={15} aria-hidden="true" /> Sign out
					</button>
				</form>
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<KeyRound size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">Change password</h2>
				</div>
				<p class="mt-2 text-sm text-muted">
					Minimum 12 characters. Changing the password signs out all other sessions.
				</p>
				<form method="POST" action="?/changePassword" class="mt-4 grid gap-3 sm:grid-cols-2">
					<div>
						<label class="label" for="pw-current">Current password</label>
						<input id="pw-current" name="currentPassword" type="password" class="input" autocomplete="current-password" required />
					</div>
					<div>
						<label class="label" for="pw-totp">Authenticator code</label>
						<input
							id="pw-totp"
							name="totpCode"
							class="input mono"
							inputmode="numeric"
							autocomplete="one-time-code"
							pattern={'[0-9]{6}'}
							maxlength="6"
							placeholder="000000"
							required
						/>
					</div>
					<div>
						<label class="label" for="pw-new">New password</label>
						<input id="pw-new" name="newPassword" type="password" class="input" autocomplete="new-password" minlength="12" maxlength="128" required />
					</div>
					<div>
						<label class="label" for="pw-confirm">Confirm new password</label>
						<input id="pw-confirm" name="confirmPassword" type="password" class="input" autocomplete="new-password" minlength="12" maxlength="128" required />
					</div>
					<div class="sm:col-span-2">
						<button class="btn btn-primary" type="submit">Update password</button>
					</div>
				</form>
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<Smartphone size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">Two-factor authentication</h2>
				</div>
				<p class="mt-2 text-sm text-muted">
					TOTP is active. Unused recovery codes:
					<span class="font-semibold text-fg">{data.recoveryCodesRemaining}</span>.
				</p>
				{#if data.pendingTotp && !totpSetup}
					<p class="mt-2 text-xs text-warn">
						A new authenticator setup is pending. Submit the form below again to get a fresh QR
						code.
					</p>
				{/if}

				{#if totpSetup}
					<div class="mt-4 rounded-xl border border-accent/40 bg-surface-2/40 p-4">
						<h3 class="text-sm font-semibold">Set up new authenticator</h3>
						<div class="mt-3 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
							<div class="rounded-xl bg-white p-2 shadow">
								<img src={totpSetup.qrDataUrl} alt="New TOTP QR code" class="h-40 w-40" />
							</div>
							<div class="min-w-0 flex-1 space-y-3">
								<div>
									<p class="label">Manual setup key</p>
									<code class="mono block break-all rounded-lg border border-line bg-bg-elevated px-3 py-2 text-xs">{totpSetup.secret}</code>
								</div>
								<form method="POST" action="?/confirmTotpReset" class="space-y-2">
									<label class="label" for="new-totp-code">Code from new authenticator</label>
									<div class="flex gap-2">
										<input
											id="new-totp-code"
											name="newTotpCode"
											class="input mono min-w-0 flex-1"
											inputmode="numeric"
											autocomplete="one-time-code"
											pattern={'[0-9]{6}'}
											maxlength="6"
											placeholder="000000"
											required
										/>
										<button class="btn btn-primary" type="submit">Confirm</button>
									</div>
									<p class="hint">Old authenticator codes stop working once confirmed.</p>
								</form>
							</div>
						</div>
					</div>
				{:else}
					<div class="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
						<form method="POST" action="?/regenerateRecovery" class="space-y-2.5">
							<h3 class="text-sm font-semibold">Regenerate recovery codes</h3>
							<p class="text-xs text-muted">Invalidates all existing recovery codes.</p>
							<input name="currentPassword" type="password" class="input input-sm" autocomplete="current-password" placeholder="Current password" aria-label="Current password for recovery codes" required />
							<input name="totpCode" class="input input-sm mono" inputmode="numeric" autocomplete="one-time-code" pattern={'[0-9]{6}'} maxlength="6" placeholder="Authenticator code" aria-label="Authenticator code for recovery codes" required />
							<button class="btn btn-secondary btn-sm" type="submit">
								<RefreshCw size={14} aria-hidden="true" /> Regenerate codes
							</button>
						</form>
						<form method="POST" action="?/beginTotpReset" class="space-y-2.5">
							<h3 class="text-sm font-semibold">Set up a new authenticator</h3>
							<p class="text-xs text-muted">Use if you changed or lost your phone.</p>
							<input name="currentPassword" type="password" class="input input-sm" autocomplete="current-password" placeholder="Current password" aria-label="Current password for new authenticator" required />
							<input name="totpCode" class="input input-sm mono" inputmode="numeric" autocomplete="one-time-code" pattern={'[0-9]{6}'} maxlength="6" placeholder="Current authenticator code" aria-label="Current authenticator code" required />
							<button class="btn btn-secondary btn-sm" type="submit">
								<Smartphone size={14} aria-hidden="true" /> Start setup
							</button>
						</form>
					</div>
				{/if}
			</section>
		</div>

		<div class="min-w-0 space-y-5">
			<section class="card p-5 sm:p-6">
				<div class="flex items-start justify-between gap-3">
					<div class="flex items-center gap-2 text-accent">
						<Bot size={18} aria-hidden="true" />
						<h2 class="section-title text-fg">AI assistant</h2>
					</div>
					<span
						class="badge {!data.ai.configured
							? 'badge-defective'
							: data.ai.enabled
								? 'badge-in_use'
								: 'badge-retired'}"
					>
						{!data.ai.configured ? 'Not configured' : data.ai.enabled ? 'Enabled' : 'Disabled'}
					</span>
				</div>
				<p class="mt-2 text-sm text-muted">
					Optional in-app chat assistant that can inspect photos, attach them to item entries on
					request and access the same inventory tools as MCP. Deletions always require your
					confirmation in the chat. The provider is configured server-side via environment variables;
					the API key is never sent to the browser.
				</p>

				<dl class="mt-4 grid gap-2 rounded-xl border border-line bg-bg-elevated p-3.5 text-xs">
					<div class="flex items-baseline justify-between gap-3">
						<dt class="shrink-0 text-faint">Endpoint</dt>
						<dd class="mono min-w-0 break-all text-right text-muted">
							{data.ai.apiUrlDisplay ?? 'Not set'}
						</dd>
					</div>
					<div class="flex items-baseline justify-between gap-3">
						<dt class="shrink-0 text-faint">Model</dt>
						<dd class="mono min-w-0 break-all text-right text-muted">
							{data.ai.model ?? 'Provider default'}
						</dd>
					</div>
					<div class="flex items-baseline justify-between gap-3">
						<dt class="shrink-0 text-faint">API key</dt>
						<dd class="text-right text-muted">{data.ai.hasKey ? 'Configured' : 'Not set'}</dd>
					</div>
				</dl>

				{#if !data.ai.configured}
					<div class="alert alert-warn mt-4 text-xs">
						<CircleExclamationPoint size={15} aria-hidden="true" />
						<span>
							Set <code class="mono">AI_API_URL</code> (OpenAI-compatible endpoint, e.g. Gemini or
							OpenAI), optionally <code class="mono">AI_MODEL</code> and
							<code class="mono">AI_API_KEY</code> in <code class="mono">.env</code>, then restart
							the container. See <code class="mono">.env.example</code>.
						</span>
					</div>
				{/if}

				<form method="POST" action="?/toggleAi" class="mt-4 flex flex-wrap items-center gap-3">
					<input type="hidden" name="enabled" value={data.ai.enabled ? 'false' : 'true'} />
					<button
						type="submit"
						class="ai-switch"
						role="switch"
						aria-checked={data.ai.enabled}
						aria-label={data.ai.enabled ? 'Disable AI assistant' : 'Enable AI assistant'}
						disabled={!data.ai.configured}
					>
						<span class="ai-switch-thumb"></span>
					</button>
					<span class="text-sm font-medium">{data.ai.enabled ? 'Enabled' : 'Disabled'}</span>
					{#if data.ai.configured && data.ai.enabled}
						<a href="/chat" class="btn btn-secondary btn-sm ml-auto">
							<Bot size={14} aria-hidden="true" /> Open AI Chat
						</a>
					{/if}
				</form>
				{#if !data.ai.configured}
					<p class="hint">
						The toggle becomes available once an AI provider endpoint is configured and RackTrack
						has been restarted.
					</p>
				{:else}
					<p class="hint">
						When enabled, an <strong class="text-muted">AI Chat</strong> entry appears in the
						navigation. The assistant can read and modify inventory via MCP tools, attach current
						photos to items on request, and delete items only after you confirm the deletion in the
						chat.
					</p>
				{/if}
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<KeyRound size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">MCP &amp; API keys</h2>
				</div>
				<p class="mt-2 text-sm text-muted">
					Connect AI assistants to your inventory via the Model Context Protocol (Streamable HTTP).
					API keys allow <strong class="text-fg">reading and writing inventory items and locations</strong>
					— they cannot change admin settings, sessions or other API keys.
				</p>
				<div class="mt-3 rounded-xl border border-line bg-bg-elevated px-3.5 py-2.5">
					<p class="text-[11px] font-semibold uppercase tracking-wider text-faint">MCP endpoint</p>
					<code class="mono mt-0.5 block break-all text-xs">{data.mcpUrl}</code>
				</div>

				{#if data.apiKeys.length === 0}
					<p class="mt-4 rounded-xl border border-dashed border-line-strong bg-surface-2/30 px-3.5 py-3 text-sm text-faint">
						No API keys yet. Generate one below to enable MCP access.
					</p>
				{:else}
					<ul class="mt-4 divide-y divide-line/70">
						{#each data.apiKeys as apiKey (apiKey.id)}
							<li class="flex flex-col gap-2 py-3 first:pt-0 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0">
									<div class="flex flex-wrap items-center gap-2">
										<span class="truncate text-sm font-semibold">{apiKey.name}</span>
										<code class="mono rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">{apiKey.keyPrefix}…</code>
									</div>
									<p class="mt-1 text-[11px] text-faint">
										Created {formatDateTime(apiKey.createdAt)} ·
										{#if apiKey.lastUsedAt}
											last used {formatDateTime(apiKey.lastUsedAt)}{apiKey.lastUsedIp ? ` from ${apiKey.lastUsedIp}` : ''}
										{:else}
											never used
										{/if}
									</p>
								</div>
								<form
									method="POST"
									action="?/revokeApiKey"
									onsubmit={(event) => {
										if (!window.confirm(`Revoke API key "${apiKey.name}"? Requests using it will fail immediately.`)) {
											event.preventDefault();
										}
									}}
								>
									<input type="hidden" name="id" value={apiKey.id} />
									<button class="btn btn-danger btn-sm shrink-0" type="submit">
										<Trash size={13} aria-hidden="true" /> Revoke
									</button>
								</form>
							</li>
						{/each}
					</ul>
				{/if}

				<form method="POST" action="?/createApiKey" class="mt-4 flex gap-2 border-t border-line pt-4">
					<label class="sr-only" for="api-key-name">API key name</label>
					<input
						id="api-key-name"
						name="name"
						class="input input-sm min-w-0 flex-1"
						placeholder="Key name (e.g. Claude Desktop)"
						maxlength="60"
						autocomplete="off"
					/>
					<button class="btn btn-primary btn-sm" type="submit">
						<Plus size={14} aria-hidden="true" /> Generate key
					</button>
				</form>
				<p class="mt-2 text-xs leading-relaxed text-faint">
					The full key is shown only once. Keep it secret and revoke it here if it leaks. Client
					examples and the tool reference are in <code class="mono text-muted">docs/MCP.md</code>.
				</p>
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center justify-between gap-3">
					<div class="flex items-center gap-2 text-accent">
						<Smartphone size={18} aria-hidden="true" />
						<h2 class="section-title text-fg">Active sessions</h2>
					</div>
					<form method="POST" action="?/revokeOtherSessions">
						<button class="btn btn-secondary btn-sm" type="submit">Sign out others</button>
					</form>
				</div>
				<ul class="mt-4 divide-y divide-line/70">
					{#each data.sessions as session (session.id)}
						<li class="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
							<div class="min-w-0">
								<div class="flex flex-wrap items-center gap-2">
									<span class="text-sm font-semibold">{session.ip || 'Unknown IP'}</span>
									{#if session.isCurrent}<span class="badge badge-in_use">This device</span>{/if}
								</div>
								<p class="mt-0.5 truncate text-xs text-muted" title={session.userAgent}>
									{session.userAgent || 'Unknown browser'}
								</p>
								<p class="mt-1 text-[11px] text-faint">
									Last seen {formatDateTime(session.lastSeenAt)} · Created {formatDateTime(session.createdAt)}
								</p>
							</div>
							<form method="POST" action="?/revokeSession">
								<input type="hidden" name="sessionId" value={session.id} />
								<button class="btn btn-ghost btn-sm shrink-0" type="submit">
									<LogOut size={14} aria-hidden="true" /> Sign out
								</button>
							</form>
						</li>
					{/each}
				</ul>
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<Tags size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">Categories</h2>
				</div>
				<ul class="mt-4 space-y-2">
					{#each data.categories as category (category.id)}
						<li class="rounded-xl border border-line bg-surface-2/30 px-3.5 py-2.5">
							<div class="flex items-center justify-between gap-3">
								<div class="min-w-0">
									<p class="truncate text-sm font-medium">{category.name}</p>
									<p class="text-[11px] text-faint">{pluralize(category.itemCount, 'item')}</p>
								</div>
								<details class="category-edit">
									<summary class="btn btn-ghost btn-sm">Edit</summary>
									<div class="mt-2.5 space-y-2.5 border-t border-line pt-2.5">
										<form method="POST" action="?/renameCategory" class="flex gap-2">
											<input type="hidden" name="id" value={category.id} />
											<input
												name="name"
												class="input input-sm min-w-0 flex-1"
												value={category.name}
												maxlength="40"
												aria-label={`New name for ${category.name}`}
												required
											/>
											<button class="btn btn-secondary btn-sm" type="submit">Rename</button>
										</form>
										<form
											method="POST"
											action="?/deleteCategory"
											onsubmit={(event) => {
												if (!window.confirm(`Delete category "${category.name}"?`)) event.preventDefault();
											}}
										>
											<input type="hidden" name="id" value={category.id} />
											<button class="btn btn-danger btn-sm" type="submit" disabled={category.itemCount > 0}>
												<Trash size={13} aria-hidden="true" /> Delete
											</button>
											{#if category.itemCount > 0}
												<span class="ml-2 text-[11px] text-faint">Still used by items</span>
											{/if}
										</form>
									</div>
								</details>
							</div>
						</li>
					{/each}
				</ul>
				<form method="POST" action="?/createCategory" class="mt-4 flex gap-2 border-t border-line pt-4">
					<label class="sr-only" for="new-category">New category name</label>
					<input
						id="new-category"
						name="name"
						class="input input-sm min-w-0 flex-1"
						placeholder="New category name"
						maxlength="40"
						required
					/>
					<button class="btn btn-primary btn-sm" type="submit">
						<Plus size={14} aria-hidden="true" /> Add
					</button>
				</form>
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center gap-2 text-accent">
					<Download size={18} aria-hidden="true" />
					<h2 class="section-title text-fg">Export & backup</h2>
				</div>
				<p class="mt-2 text-sm text-muted">
					Download your data at any time. JSON contains all records without binaries and without
					secrets; ZIP adds every photo. CSV is Excel-friendly (UTF-8, semicolon).
				</p>
				<div class="mt-4 flex flex-wrap gap-2">
					<a class="btn btn-secondary" href="/api/export?format=json" download>
						<Download size={15} aria-hidden="true" /> Full JSON
					</a>
					<a class="btn btn-secondary" href="/api/export?format=zip" download>
						<Download size={15} aria-hidden="true" /> Full ZIP (with photos)
					</a>
					<a class="btn btn-secondary" href="/api/export?format=csv" download>
						<Download size={15} aria-hidden="true" /> CSV (all items)
					</a>
				</div>
				<p class="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-faint">
					For a complete backup, stop the container and back up
					<code class="mono text-muted">/mnt/user/appdata/rack-track</code> (mapped to
					<code class="mono text-muted">/config</code>) with Unraid's appdata backup. The database
					file is not encrypted at rest; protect your NAS and backups accordingly.
				</p>
			</section>
		</div>
	</div>
</div>

<style>
	.category-edit > summary {
		list-style: none;
	}
	.category-edit > summary::-webkit-details-marker {
		display: none;
	}
	.category-edit[open] {
		flex-basis: 100%;
	}
	.ai-switch {
		display: inline-flex;
		align-items: center;
		width: 2.85rem;
		height: 1.65rem;
		padding: 0.16rem;
		border-radius: 999px;
		border: 1px solid var(--line-strong);
		background: var(--surface-2);
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
	}
	.ai-switch[aria-checked='true'] {
		background: var(--accent);
		border-color: var(--accent);
	}
	.ai-switch:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.ai-switch-thumb {
		display: block;
		width: 1.15rem;
		height: 1.15rem;
		border-radius: 999px;
		background: var(--fg);
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
		transition: transform 0.15s ease, background-color 0.15s ease;
	}
	.ai-switch[aria-checked='true'] .ai-switch-thumb {
		transform: translateX(1.18rem);
		background: var(--accent-fg);
	}
</style>
