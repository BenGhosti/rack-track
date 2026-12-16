<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		ArrowRight,
		Check,
		Copy,
		Download,
		KeyRound,
		ShieldCheck,
		Smartphone
	} from '@lucide/svelte';

	let step = $state(1);
	let busy = $state(false);
	let error = $state('');

	let token = $state('');
	let username = $state('');
	let password = $state('');
	let confirmPassword = $state('');

	let totp = $state<{ qrDataUrl: string; secret: string; username: string } | null>(null);
	let code = $state('');

	let recoveryCodes = $state<string[]>([]);
	let saved = $state(false);
	let copied = $state(false);

	async function postJson(url: string, body: unknown) {
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const data = await response.json().catch(() => ({ error: 'Unexpected server response.' }));
		if (!response.ok) throw new Error(data.error ?? 'Request failed.');
		return data;
	}

	async function submitToken() {
		error = '';
		busy = true;
		try {
			await postJson('/api/setup/token', { token });
			step = 2;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed.';
		} finally {
			busy = false;
		}
	}

	async function submitAccount() {
		error = '';
		if (password !== confirmPassword) {
			error = 'Passwords do not match.';
			return;
		}
		busy = true;
		try {
			const data = await postJson('/api/setup/account', {
				username,
				password,
				confirmPassword
			});
			totp = data.totp;
			step = 3;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed.';
		} finally {
			busy = false;
		}
	}

	async function submitConfirm() {
		error = '';
		busy = true;
		try {
			const data = await postJson('/api/setup/confirm', { code });
			recoveryCodes = data.recoveryCodes;
			step = 4;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed.';
		} finally {
			busy = false;
		}
	}

	async function copyCodes() {
		try {
			await navigator.clipboard.writeText(recoveryCodes.join('\n'));
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			error = 'Could not copy to clipboard. Please select and copy the codes manually.';
		}
	}

	function downloadCodes() {
		const blob = new Blob([`RackTrack recovery codes\n\n${recoveryCodes.join('\n')}\n`], {
			type: 'text/plain'
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'racktrack-recovery-codes.txt';
		link.click();
		URL.revokeObjectURL(url);
	}

	function finish() {
		if (saved) void goto('/');
	}
</script>

<svelte:head>
	<title>Set up RackTrack</title>
</svelte:head>

<div class="card p-6 sm:p-7">
	<div class="mb-6 flex items-center gap-2 text-xs font-semibold tracking-wide text-faint">
		{#each [1, 2, 3, 4] as index}
			<span
				class="flex h-6 w-6 items-center justify-center rounded-full border text-[11px] {step > index
					? 'border-accent bg-accent text-accent-fg'
					: step === index
						? 'border-accent text-accent'
						: 'border-line-strong text-faint'}"
			>
				{#if step > index}<Check size={13} aria-hidden="true" />{:else}{index}{/if}
			</span>
			{#if index < 4}<span class="h-px flex-1 bg-line"></span>{/if}
		{/each}
	</div>

	{#if error}
		<div class="alert alert-error mb-5" role="alert">{error}</div>
	{/if}

	{#if step === 1}
		<div class="mb-1 flex items-center gap-2 text-accent">
			<KeyRound size={18} aria-hidden="true" />
			<span class="text-xs font-semibold uppercase tracking-widest">First-time setup</span>
		</div>
		<h1 class="text-2xl font-bold">Enter your setup token</h1>
		<p class="mt-2 text-sm text-muted">
			The one-time token is printed in the container log and stored in
			<code class="mono text-xs text-fg">/config/setup-token</code>. It is required before an admin
			account exists.
		</p>
		<form class="mt-5 space-y-4" onsubmit={(event) => { event.preventDefault(); void submitToken(); }}>
			<div>
				<label class="label" for="setup-token">Setup token</label>
				<input
					id="setup-token"
					class="input mono uppercase"
					bind:value={token}
					placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
					autocomplete="off"
					autocapitalize="characters"
					spellcheck="false"
					required
				/>
			</div>
			<button class="btn btn-primary w-full" type="submit" disabled={busy || !token.trim()}>
				Continue <ArrowRight size={16} aria-hidden="true" />
			</button>
		</form>
	{:else if step === 2}
		<div class="mb-1 flex items-center gap-2 text-accent">
			<ShieldCheck size={18} aria-hidden="true" />
			<span class="text-xs font-semibold uppercase tracking-widest">Admin account</span>
		</div>
		<h1 class="text-2xl font-bold">Create your admin login</h1>
		<p class="mt-2 text-sm text-muted">
			There is exactly one admin account and no public registration. Use a unique passphrase of at
			least 12 characters.
		</p>
		<form class="mt-5 space-y-4" onsubmit={(event) => { event.preventDefault(); void submitAccount(); }}>
			<div>
				<label class="label" for="setup-username">Username</label>
				<input
					id="setup-username"
					class="input"
					bind:value={username}
					autocomplete="username"
					autocapitalize="none"
					spellcheck="false"
					minlength="3"
					maxlength="32"
					required
				/>
			</div>
			<div>
				<label class="label" for="setup-password">Password (min. 12 characters)</label>
				<input
					id="setup-password"
					class="input"
					type="password"
					bind:value={password}
					autocomplete="new-password"
					minlength="12"
					maxlength="128"
					required
				/>
			</div>
			<div>
				<label class="label" for="setup-password-confirm">Confirm password</label>
				<input
					id="setup-password-confirm"
					class="input"
					type="password"
					bind:value={confirmPassword}
					autocomplete="new-password"
					minlength="12"
					maxlength="128"
					required
				/>
			</div>
			<button
				class="btn btn-primary w-full"
				type="submit"
				disabled={busy || !username.trim() || password.length < 12 || !confirmPassword}
			>
				Continue <ArrowRight size={16} aria-hidden="true" />
			</button>
		</form>
	{:else if step === 3 && totp}
		<div class="mb-1 flex items-center gap-2 text-accent">
			<Smartphone size={18} aria-hidden="true" />
			<span class="text-xs font-semibold uppercase tracking-widest">Two-factor authentication</span>
		</div>
		<h1 class="text-2xl font-bold">Add RackTrack to your authenticator</h1>
		<p class="mt-2 text-sm text-muted">
			Scan this QR code with an authenticator app (Aegis, 1Password, Google Authenticator, …) and
			enter the 6-digit code to confirm.
		</p>
		<div class="mt-5 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
			<div class="rounded-xl bg-white p-2.5 shadow-lg">
				<img src={totp.qrDataUrl} alt="QR code for RackTrack TOTP setup" class="h-44 w-44" />
			</div>
			<div class="min-w-0 flex-1 space-y-3">
				<div>
					<p class="label">Manual setup key</p>
					<code class="mono block break-all rounded-lg border border-line bg-bg-elevated px-3 py-2 text-xs">{totp.secret}</code>
				</div>
				<p class="text-xs text-faint">
					Account: <span class="text-muted">{totp.username}</span> · Type: TOTP · 6 digits · 30 s
				</p>
			</div>
		</div>
		<form class="mt-5 space-y-4" onsubmit={(event) => { event.preventDefault(); void submitConfirm(); }}>
			<div>
				<label class="label" for="setup-code">6-digit code</label>
				<input
					id="setup-code"
					class="input mono text-center text-xl tracking-[0.4em]"
					bind:value={code}
					inputmode="numeric"
					autocomplete="one-time-code"
					maxlength="6"
					placeholder="000000"
					required
				/>
			</div>
			<button class="btn btn-primary w-full" type="submit" disabled={busy || !/^\d{6}$/.test(code)}>
				Verify &amp; finish <ArrowRight size={16} aria-hidden="true" />
			</button>
		</form>
	{:else if step === 4}
		<div class="mb-1 flex items-center gap-2 text-ok">
			<ShieldCheck size={18} aria-hidden="true" />
			<span class="text-xs font-semibold uppercase tracking-widest">Save recovery codes</span>
		</div>
		<h1 class="text-2xl font-bold">Your recovery codes</h1>
		<p class="mt-2 text-sm text-muted">
			Each code works once if you lose access to your authenticator app. This is the only time the
			codes are shown. Store them somewhere safe and offline.
		</p>
		<ul class="mono mt-5 grid grid-cols-2 gap-2 rounded-xl border border-line bg-bg-elevated p-4 text-sm">
			{#each recoveryCodes as recoveryCode}
				<li class="rounded-md bg-surface-2 px-2 py-1.5 text-center tracking-wider">{recoveryCode}</li>
			{/each}
		</ul>
		<div class="mt-3 flex gap-2">
			<button class="btn btn-secondary btn-sm flex-1" type="button" onclick={copyCodes}>
				{#if copied}<Check size={14} aria-hidden="true" /> Copied{:else}<Copy size={14} aria-hidden="true" /> Copy{/if}
			</button>
			<button class="btn btn-secondary btn-sm flex-1" type="button" onclick={downloadCodes}>
				<Download size={14} aria-hidden="true" /> Download .txt
			</button>
		</div>
		<label class="mt-5 flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-surface-2/50 p-3 text-sm">
			<input class="mt-0.5 h-4 w-4 accent-[var(--accent)]" type="checkbox" bind:checked={saved} />
			<span>I have saved these recovery codes in a safe place.</span>
		</label>
		<button class="btn btn-primary mt-4 w-full" type="button" disabled={!saved} onclick={finish}>
			Open RackTrack <ArrowRight size={16} aria-hidden="true" />
		</button>
	{/if}
</div>
