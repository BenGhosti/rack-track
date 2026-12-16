<script lang="ts">
	import { ShieldCheck } from '@lucide/svelte';
</script>

<div class="flex min-h-screen flex-col items-center justify-center px-4 py-10">
	<div class="mb-7 flex flex-col items-center text-center">
		<a href="/" class="flex items-center gap-3" aria-label="RackTrack">
			<img src="/icons/icon.svg" alt="" class="h-12 w-12 rounded-xl shadow-lg" />
			<span class="font-display text-3xl font-bold tracking-tight">RackTrack</span>
		</a>
		<p class="mt-2 text-sm text-muted">Know what you own. Know where it lives.</p>
	</div>

	<div class="w-full max-w-md">
		<slot />
	</div>

	<p class="mt-6 flex items-center gap-1.5 text-xs text-faint">
		<ShieldCheck size={14} aria-hidden="true" />
		Private, self-hosted hardware inventory
	</p>
</div>
