<script lang="ts">
	import { enhance } from '$app/forms';
	import { ArrowRight, Info, LockKeyhole } from '@lucide/svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let submitting = $state(false);
</script>

<svelte:head>
	<title>Sign in · RackTrack</title>
</svelte:head>

<div class="card p-6 sm:p-7">
	<div class="mb-1 flex items-center gap-2 text-accent">
		<LockKeyhole size={18} aria-hidden="true" />
		<span class="text-xs font-semibold uppercase tracking-widest">Restricted access</span>
	</div>
	<h1 class="text-2xl font-bold">Sign in</h1>
	<p class="mt-2 text-sm text-muted">
		This inventory contains sensitive infrastructure details. Sign in with your password, then
		confirm with your authenticator code.
	</p>

	{#if data.notice}
		<div class="alert alert-info mt-5" role="status">
			<Info size={16} aria-hidden="true" />
			<span>{data.notice}</span>
		</div>
	{/if}

	{#if form?.error}
		<div class="alert alert-error mt-5" role="alert">{form.error}</div>
	{/if}

	<form
		method="POST"
		class="mt-5 space-y-4"
		use:enhance={() => {
			submitting = true;
			return async ({ update }) => {
				await update();
				submitting = false;
			};
		}}
	>
		<input type="hidden" name="next" value={data.next} />
		<div>
			<label class="label" for="username">Username</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				id="username"
				name="username"
				class="input"
				value={form?.username ?? ''}
				autocomplete="username"
				autocapitalize="none"
				spellcheck="false"
				required
				autofocus
			/>
		</div>
		<div>
			<label class="label" for="password">Password</label>
			<input
				id="password"
				name="password"
				type="password"
				class="input"
				autocomplete="current-password"
				required
			/>
		</div>
		<button class="btn btn-primary w-full" type="submit" disabled={submitting}>
			{submitting ? 'Checking…' : 'Continue'}
			<ArrowRight size={16} aria-hidden="true" />
		</button>
	</form>

	<p class="mt-5 text-center text-xs text-faint">
		No account recovery by email. Keep your recovery codes and container access safe.
	</p>
</div>
