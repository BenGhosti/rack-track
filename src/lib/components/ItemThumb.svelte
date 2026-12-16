<script lang="ts">
	import { Package } from '@lucide/svelte';

	let {
		imageId,
		name,
		className = 'h-11 w-11'
	}: { imageId: string | null; name: string; className?: string } = $props();
</script>

{#if imageId}
	<img
		src={`/api/images/${imageId}?variant=thumb`}
		alt={`${name} photo`}
		class="{className} shrink-0 rounded-lg border border-line object-cover"
		loading="lazy"
		decoding="async"
	/>
{:else}
	<span
		class="{className} flex shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-faint"
		aria-hidden="true"
	>
		<Package size={18} />
	</span>
{/if}
