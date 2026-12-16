<script lang="ts">
	import { enhance } from '$app/forms';
	import { ArrowLeft, ArrowRight, KeyRound, ShieldCheck } from '@lucide/svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let submitting = $state(false);
</script>

<svelte:head>
	<title>Two-factor verification · RackTrack</title>
</svelte:head>

<div class="card p-6 sm:p-7">
	<div class="mb-1 flex items-center gap-2 text-accent">
		<ShieldCheck size={18} aria-hidden="true" />
		<span class="text-xs font-semibold uppercase tracking-widest">Step 2 of 2</span>
	</div>
	<h1 class="text-2xl font-bold">Confirm it's you</h1>
	<p class="mt-2 text-sm text-muted">
		Enter the current 6-digit code from your authenticator app, or use one of your recovery codes.
	</p>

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
		<input type="hidden" name="method" value="totp" />
		<input type="hidden" name="next" value={data.next} />
		<div>
			<label class="label" for="code">Authenticator code</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				id="code"
				name="code"
				class="input mono text-center text-2xl tracking-[0.45em]"
				inputmode="numeric"
				autocomplete="one-time-code"
				pattern={'[0-9]{6}'}
				maxlength="6"
				placeholder="000000"
				required
				autofocus
			/>
		</div>
		<button class="btn btn-primary w-full" type="submit" disabled={submitting}>
			{submitting ? 'Verifying…' : 'Verify & sign in'}
			<ArrowRight size={16} aria-hidden="true" />
		</button>
	</form>

	<div class="my-5 flex items-center gap-3 text-xs text-faint">
		<span class="h-px flex-1 bg-line"></span>
		OR USE A RECOVERY CODE
		<span class="h-px flex-1 bg-line"></span>
	</div>

	<form
		method="POST"
		class="space-y-3"
		use:enhance={() => {
			submitting = true;
			return async ({ update }) => {
				await update();
				submitting = false;
			};
		}}
	>
		<input type="hidden" name="method" value="recovery" />
		<input type="hidden" name="next" value={data.next} />
		<div>
			<label class="label" for="recoveryCode">Recovery code</label>
			<div class="flex gap-2">
				<input
					id="recoveryCode"
					name="recoveryCode"
					class="input mono uppercase"
					placeholder="XXXX-XXXX-XXXX"
					autocomplete="off"
					autocapitalize="characters"
					spellcheck="false"
					required
				/>
				<button class="btn btn-secondary" type="submit" disabled={submitting}>
					<KeyRound size={15} aria-hidden="true" /> Use
				</button>
			</div>
			<p class="hint">Each recovery code works only once.</p>
		</div>
	</form>

	<a
		href={`/login?next=${encodeURIComponent(data.next)}`}
		class="mt-5 inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg"
	>
		<ArrowLeft size={14} aria-hidden="true" /> Start over
	</a>
</div>
