<script lang="ts">
	import { page } from '$app/stores';
</script>

<svelte:head>
	<title>Error · RackTrack</title>
</svelte:head>

<div class="flex min-h-screen items-center justify-center px-4 py-12">
	<div class="card w-full max-w-md p-8 text-center">
		<img src="/icons/favicon.svg" alt="" class="mx-auto mb-4 h-12 w-12" />
		<p class="mono text-xs font-semibold tracking-widest text-accent">
			{$page.status === 404 ? 'NOT FOUND' : `ERROR ${$page.status}`}
		</p>
		<h1 class="mt-2 text-2xl font-bold">
			{$page.status === 404 ? 'This page does not exist' : 'Something went wrong'}
		</h1>
		<p class="mt-2 text-sm text-muted">
			{$page.status === 404
				? 'The page may have been moved, or the item was deleted.'
				: ($page.error?.message ?? 'An unexpected error occurred. Please try again.')}
		</p>
		<a href="/" class="btn btn-primary mt-6">Back to dashboard</a>
	</div>
</div>
