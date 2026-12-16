<script lang="ts">
	import { ArrowLeft } from '@lucide/svelte';
	import ItemForm from '$lib/components/ItemForm.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const initial = $derived(form?.values ? { ...form.values } : data.initial);
</script>

<svelte:head>
	<title>Edit {data.item.name} · RackTrack</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-5">
	<div>
		<a
			href={`/items/${data.item.id}`}
			class="mb-3 inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg"
		>
			<ArrowLeft size={15} aria-hidden="true" /> Back to item
		</a>
		<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Edit item</p>
		<h1 class="page-title mt-1">{data.item.name}</h1>
	</div>

	<ItemForm
		options={data.options}
		{initial}
		error={form?.error ?? ''}
		submitLabel="Save changes"
		cancelHref={`/items/${data.item.id}`}
	/>
</div>
