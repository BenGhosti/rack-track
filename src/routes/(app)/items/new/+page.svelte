<script lang="ts">
	import { ArrowLeft } from '@lucide/svelte';
	import ItemForm from '$lib/components/ItemForm.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const initial = $derived(
		form?.values
			? { ...form.values }
			: { barcode: data.barcode, parentItemId: data.parentItemId, quantity: '1' }
	);
</script>

<svelte:head>
	<title>Add item · RackTrack</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-5">
	<div>
		<a href="/items" class="mb-3 inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg">
			<ArrowLeft size={15} aria-hidden="true" /> Back to inventory
		</a>
		<h1 class="page-title">Add item</h1>
		<p class="page-subtitle mt-1">Record a piece of hardware, where it is used and where it is stored.</p>
	</div>

	<ItemForm
		options={data.options}
		{initial}
		error={form?.error ?? ''}
		allowPhotos
		submitLabel="Add item"
		cancelHref="/items"
	/>
</div>
