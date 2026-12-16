<script lang="ts">
	import { WifiOff } from '@lucide/svelte';
</script>

<svelte:head>
	<title>Offline · RackTrack</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center px-4 py-12">
	<div class="card w-full max-w-md p-8 text-center">
		<div class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-accent">
			<WifiOff size={26} aria-hidden="true" />
		</div>
		<h1 class="mt-5 text-2xl font-bold">You're offline</h1>
		<p class="mt-2 text-sm text-muted">
			RackTrack needs a network connection to reach your inventory. For privacy and security, no
			inventory data or photos are stored in the offline cache.
		</p>
		<a href="/" class="btn btn-primary mt-6">Try again</a>
	</div>
</div>
